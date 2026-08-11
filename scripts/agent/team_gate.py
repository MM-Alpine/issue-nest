#!/usr/bin/env python3
"""Agent Team lifecycle gates for issue-nest: TaskCompleted and TeammateIdle.

These are WORKER-level gates. They deliberately do not duplicate the Stop gate in check.py,
which remains the Lead's global completion boundary. The split is:

    TaskCompleted   -> worker task completion gate  (this file)
    TeammateIdle    -> worker lifecycle guard       (this file)
    Stop            -> Lead/global completion gate  (check.py, unchanged)

Worker-level validation is intentionally the Docker-free `task` profile only: backend typecheck,
lint and the DB-free unit suite, plus frontend typecheck and lint, plus dependency policy. The
backend integration suite shares one `issuehub_test` database, truncates all tables before every
test and sets `fileParallelism: false`, so concurrent workers running it would destroy each other's
fixtures. Integration, coverage and build stay Lead-owned and serialized.

Hook payloads are the ones Claude Code 2.1.153 actually sends (verified against the binary's schema):

    TaskCompleted  {hook_event_name, task_id, task_subject, task_description?,
                    teammate_name?, team_name?}
    TeammateIdle   {hook_event_name, teammate_name, team_name}

plus the common base fields (session_id, cwd, transcript_path, ...). Nothing else is assumed.

Blocking contract: exit 2 with a reason on stderr. Claude surfaces it as
"TaskCompleted hook feedback: <reason>" and the worker keeps working.
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import cache_file, load_policy  # noqa: E402
import check as agent_check  # noqa: E402  (library use only; its main() is __main__-guarded)

ALLOW, BLOCK = 0, 2
TASK_STATUS_OPEN = ('pending', 'in_progress')
# The task record Claude writes has no owner field. Accept any of these if a future
# version adds one, rather than guessing a single name.
OWNER_KEYS = ('assignee', 'owner', 'teammate', 'teammate_name', 'assignedTo', 'assigned_to', 'claimedBy')


def _read_payload() -> dict:
    try:
        data = json.load(sys.stdin)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _state_path(repo: Path) -> Path:
    return cache_file(repo, 'team-task-state.json')


def _load_state(repo: Path) -> dict:
    p = _state_path(repo)
    if not p.exists():
        return {}
    try:
        d = json.loads(p.read_text(encoding='utf-8'))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _save_state(repo: Path, state: dict) -> None:
    p = _state_path(repo)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(state, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def _fingerprint(errors: list[str]) -> str:
    return hashlib.sha256('\n'.join(sorted(errors)).encode()).hexdigest()


def task_completed(payload: dict) -> tuple[int, str]:
    """Block completion when the worker's own task-level validation is failing.

    Malformed input never bypasses the gate: an unparsable payload still runs the checks.
    """
    repo, policy = load_policy()
    task_id = str(payload.get('task_id') or 'unknown')
    subject = str(payload.get('task_subject') or '').strip()

    errors: list[str] = []
    results: list = []
    agent_check.run_component_checks(repo, policy, 'task', errors, results, False)
    agent_check.dependency_policy(repo, policy, errors)

    if not errors:
        state = _load_state(repo)
        state.pop(task_id, None)
        _save_state(repo, state)
        passed = ', '.join(f'{n}:{c}' for n, c, s in results if str(s).startswith('PASS')) or 'none'
        return ALLOW, f'task-level validation passed for task {task_id} ({passed})'

    # A failure identical to a recorded baseline is pre-existing, not this worker's regression.
    # run_component_checks already reports those as PREEXISTING_FAIL rather than FAIL.
    state = _load_state(repo)
    fp = _fingerprint(errors)
    prev = state.get(task_id) or {}
    count = int(prev.get('count', 0)) + 1 if prev.get('fingerprint') == fp else 1
    state[task_id] = {'fingerprint': fp, 'count': count}
    _save_state(repo, state)

    budget = int((policy.get('completionPolicy') or {}).get('stopRetryBudget', 3))
    head = f'Task completion blocked{f" — {subject}" if subject else ""}.'
    body = '\n'.join('- ' + e.splitlines()[0] for e in errors[:8])
    fix = ('\nRun your task-level gate and fix the failures you own:\n'
           '    python3 -B scripts/agent/check.py --profile task\n'
           '\nValidate only your assigned scope. Do not run the integration suite '
           '(--profile feature or higher): it shares one test database and is serialized under the Lead.')

    if count >= budget:
        return BLOCK, (f'{head}\n{body}\n'
                       f'\nThis identical failure has now blocked completion {count} times. '
                       'Stop retrying and report to the Engineering Lead with what you tried and what is failing '
                       '— the cause may be outside your assigned scope (another worker\'s files, a shared '
                       'integration point, a missing approval, or an ambiguous requirement).'
                       + fix)
    return BLOCK, f'{head}\n{body}\n\nAttempt {count}/{budget}.{fix}'


def _team_tasks(team_name: str) -> list[dict]:
    """Read Claude's own team task list. Never invents state; returns [] when unreadable."""
    if not team_name:
        return []
    base = Path(os.path.expanduser('~/.claude/tasks')) / team_name
    if not base.is_dir():
        return []
    out = []
    for f in sorted(glob.glob(str(base / '*.json'))):
        try:
            d = json.loads(Path(f).read_text(encoding='utf-8'))
            if isinstance(d, dict) and d.get('id') is not None:
                out.append(d)
        except Exception:
            continue
    return out


def _owner_of(task: dict) -> str | None:
    for k in OWNER_KEYS:
        v = task.get(k)
        if isinstance(v, str) and v.strip():
            return v.strip()
    return None


def teammate_idle(payload: dict) -> tuple[int, str]:
    """Block idle only on evidence that unambiguously belongs to THIS teammate.

    Claude's task records carry no owner field in this version, so a task cannot generally be
    attributed to a teammate. Blocking on unattributable work would force a worker to finish
    someone else's task, which the ownership model forbids — so the unattributable case allows
    idle and says so rather than guessing.
    """
    teammate = str(payload.get('teammate_name') or '').strip()
    team = str(payload.get('team_name') or '').strip()
    tasks = _team_tasks(team)
    if not tasks:
        return ALLOW, f'no readable task list for team {team or "(unknown)"}; nothing to enforce'

    by_id = {str(t.get('id')): t for t in tasks}

    def open_task(t: dict) -> bool:
        return str(t.get('status') or '').lower() in TASK_STATUS_OPEN

    def actionable(t: dict) -> bool:
        # A task waiting on an incomplete dependency belongs to the Lead's replanning, not to a
        # worker spin loop.
        for dep in (t.get('blockedBy') or []):
            d = by_id.get(str(dep))
            if d is not None and open_task(d):
                return False
        return True

    mine = [t for t in tasks if open_task(t) and _owner_of(t) == teammate and teammate]
    if mine:
        actionable_mine = [t for t in mine if actionable(t)]
        if not actionable_mine:
            ids = ', '.join(str(t.get('id')) for t in mine)
            return ALLOW, (f'task(s) {ids} remain open for {teammate} but are blocked by incomplete '
                           'dependencies owned elsewhere; returning to the Lead')
        listing = '\n'.join(f'- task {t.get("id")}: {t.get("subject")} [{t.get("status")}]'
                            for t in actionable_mine[:5])
        return BLOCK, (f'Cannot go idle: you still own actionable work.\n{listing}\n'
                       '\nFinish the task and mark it complete, or if it is genuinely blocked, report the '
                       'blocker to the Engineering Lead so it can be reassigned or replanned. '
                       'Validate with: python3 -B scripts/agent/check.py --profile task')

    unowned = [t for t in tasks if open_task(t) and _owner_of(t) is None]
    if unowned:
        ids = ', '.join(str(t.get('id')) for t in unowned[:5])
        return ALLOW, (f'{len(unowned)} open task(s) ({ids}) carry no owner field in this Claude Code '
                       f'version, so they cannot be attributed to {teammate or "this teammate"}; '
                       'allowing idle rather than forcing work that may belong to another worker')
    return ALLOW, f'no open work attributable to {teammate or "this teammate"}'


def main() -> int:
    ap = argparse.ArgumentParser(description='Agent Team lifecycle gates')
    ap.add_argument('--hook', choices=['task-completed', 'teammate-idle'], required=True)
    ap.add_argument('--adapter', choices=['claude'], default='claude')
    args = ap.parse_args()

    payload = _read_payload()
    try:
        if args.hook == 'task-completed':
            code, reason = task_completed(payload)
        else:
            code, reason = teammate_idle(payload)
    except Exception as e:
        # Fail safe, per event: a worker lifecycle guard must never deadlock the team, but a
        # completion gate must never be bypassed by a broken environment.
        if args.hook == 'task-completed':
            print(f'Task completion blocked: the task gate could not run ({e}). '
                  'Fix the environment or report to the Engineering Lead; do not mark the task complete.',
                  file=sys.stderr)
            return BLOCK
        print(f'teammate-idle gate skipped: {e}')
        return ALLOW

    if code == BLOCK:
        print(reason, file=sys.stderr)
        return BLOCK
    print(reason)
    return ALLOW


if __name__ == '__main__':
    raise SystemExit(main())
