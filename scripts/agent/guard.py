#!/usr/bin/env python3
# ac-start-project:v5-managed
from __future__ import annotations
import argparse,json,os,re,sys
from pathlib import Path
sys.dont_write_bytecode=True
from common import load_policy,match_any,is_sensitive,relpath,repo_root,observed_lifecycle


def maintenance_marker(repo:Path)->Path:return repo/'.agent-cache/maintenance-approved'


def _safe_control_command(command:str)->bool:
    low=' '.join(command.lower().split())
    allowed=['scripts/agent/check.py','scripts/agent/status.py','scripts/agent/agent.py','scripts/agent/guard.py']
    if not any(x in low for x in allowed):return False
    # Read-only/status/validation invocations only. Shell redirection or inline mutators are never exempt.
    if re.search(r'[>|]|\b(?:rm|mv|cp|sed|perl|python\s+-c|python3\s+-c|truncate|tee)\b',low):return False
    return True


def _mentions_any_path(command:str,patterns:list[str],sensitive=False)->bool:
    norm=command.replace('\\','/').lower()
    if sensitive:
        # Explicit example/template env files are safe documentation/config examples, not secret stores.
        norm=norm.replace('.env.example','__env_example__').replace('.env.sample','__env_sample__').replace('.env.template','__env_template__')
    for pat in patterns:
        p=pat.replace('\\','/').lower();base=p.replace('**/','').replace('/**','').replace('*','')
        if base and base in norm:
            if sensitive and Path(base).name in {'.env.example','.env.sample','.env.template'}:continue
            return True
    return False


def classify_command(s:str,policy:dict)->str|None:
    low=s.lower()
    for pat in policy.get('denyCommandPatterns',[]):
        try:
            if re.search(pat,s,re.I):return 'security_control_change'
        except re.error:continue
    if _mentions_any_path(s,policy.get('protectedPaths',[])) and not _safe_control_command(s):return 'harness_change'
    if _mentions_any_path(s,policy.get('sensitivePaths',[]),sensitive=True):return 'secret_change'
    if any(x in low for x in ['prisma migrate reset','docker compose down -v','docker-compose down -v','docker volume rm','drop database','drop schema','truncate table','truncate ']):return 'destructive_database'
    if re.search(r'\bprisma\s+db\s+push\b',low):return 'security_control_change'
    if re.search(r'\bterraform\s+(apply|destroy)\b',low) or re.search(r'\b(?:kubectl|helm)\s+(apply|delete|upgrade|install|rollback)\b',low):return 'cloud_mutation'
    if re.search(r'\bgit\s+push\b',low):return 'git_history_rewrite' if re.search(r'(--force(?:-with-lease)?|-f(?:\s|$))',low) else 'git_remote_write'
    if re.search(r'\bgit\s+(rebase|filter-branch|filter-repo)\b',low) or re.search(r'\bgit\s+reset\s+--hard\b',low):return 'git_history_rewrite'
    if re.search(r'\b(?:npm|pnpm|yarn|bun)\s+publish\b',low) or re.search(r'\b(?:twine|cargo)\s+publish\b',low):return 'package_publish'
    if re.search(r'\b(?:pnpm|yarn|bun)\s+add(?:\s|$)',low):return 'new_dependency'
    if re.search(r'\bnpm\s+(?:install|i)\s+(?:(?:--[^\s]+)\s+)*[^-\s][^\s]*',low):return 'new_dependency'
    if re.search(r'\b(?:pip|pip3)\s+install\s+(?:(?:--[^\s]+)\s+)*[^-\s][^\s]*',low) or re.search(r'\bpoetry\s+add\b|\bpdm\s+add\b|\bcargo\s+add\b|\bgo\s+get\b',low):return 'new_dependency'
    if re.search(r'\b(?:curl|http|wget)\b',low) and re.search(r'(?i)(-x\s*(?:post|put|patch|delete)|--request\s+(?:post|put|patch|delete)|--data(?:-raw|-binary)?|-d\s)',s):return 'network_write'
    if re.search(r'\bgh\s+(?:pr\s+(?:create|merge|comment|close)|issue\s+(?:create|close|comment)|release\s+create|api\b)',low):return 'network_write'
    if re.search(r'\b(?:aws|gcloud|az)\b',low) and re.search(r'\b(create|delete|update|put|attach|detach|deploy|apply|set|start|stop|terminate|invoke)\b',low):return 'cloud_mutation'
    return None


def _patch_paths(inp:dict)->list[str]:
    text='\n'.join(str(inp.get(k,'')) for k in ('patch','content','new_string','old_string'));hits=[]
    for rx in [r'(?m)^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$',r'(?m)^\+\+\+\s+(?:b/)?(.+?)\s*$',r'(?m)^---\s+(?:a/)?(.+?)\s*$']:
        hits += [x.strip() for x in re.findall(rx,text) if x.strip() and x.strip()!='/dev/null']
    return hits


def classify_file(repo:Path,tool:str,inp:dict,policy:dict)->str|None:
    candidates=[];path=inp.get('file_path') or inp.get('path')
    if path:candidates.append(str(path))
    if tool=='apply_patch':candidates += _patch_paths(inp)
    if not candidates:return None
    rels=[]
    for path in candidates:
        p=Path(path);rel=relpath(repo,p if p.is_absolute() else repo/p)
        if rel is None:return 'harness_change'
        rels.append(rel)
    if any(match_any(rel,policy.get('protectedPaths',[])) for rel in rels):return 'harness_change'
    if any(is_sensitive(rel,policy.get('sensitivePaths',[])) for rel in rels):return 'secret_change'
    manifest_names={'package.json','pyproject.toml','requirements.txt','requirements-dev.txt','go.mod','Cargo.toml','pom.xml','build.gradle','build.gradle.kts'}
    if any(Path(rel).name in manifest_names for rel in rels):
        text=' '.join(str(inp.get(k,'')) for k in ('content','new_string','patch'));rejected=set(policy.get('rejectedDependencies',[]))
        if any(re.search(r'(?<![A-Za-z0-9_.-])'+re.escape(x)+r'(?![A-Za-z0-9_.-])',text) for x in rejected):return 'new_dependency'
        if re.search(r'(?i)(dependencies|devDependencies|optionalDependencies|peerDependencies|requirements|\[tool\.poetry\.dependencies\]|\[project\.dependencies\])',text):return 'new_dependency'
    return None


def policy_decision(action:str|None,policy:dict)->str:
    if not action:return 'allow'
    a=policy.get('approvals',{})
    if action in a.get('prohibited',[]):return 'deny'
    if action in a.get('requiresHumanApproval',[]):return 'ask'
    if action in a.get('autonomous',[]):return 'allow'
    return 'deny'


def _destructive_environment_decision(command:str,policy:dict)->tuple[bool,str]:
    env=policy.get('environments')
    if not isinstance(env,dict):return False,'Environment safety policy is not structurally configured; destructive database action fails closed.'
    cfg=env.get('destructiveDatabase') or {};patterns=[str(x) for x in cfg.get('targetPatterns') or []]
    require=bool(cfg.get('requireExplicitTarget',True))
    if not require:return True,'Explicit destructive target is not required by approved environment policy.'
    hay=[command]
    for key in cfg.get('targetEnvironmentVariables') or ['DATABASE_URL','TEST_DATABASE_URL']:
        if os.environ.get(key):hay.append(os.environ[key])
    joined=' '.join(hay).lower();hit=next((p for p in patterns if p.lower() in joined),None)
    if not patterns:return False,'No approved destructive database target patterns are configured; action fails closed.'
    if not hit:return False,'Destructive database target is unknown/not provably local or test; action fails closed before approval.'
    return True,f'Destructive database target matched approved local/test pattern {hit!r}.'


def emit(adapter:str,decision:str,reason:str):
    if decision=='allow':return 0
    if adapter=='claude':
        print(json.dumps({'hookSpecificOutput':{'hookEventName':'PreToolUse','permissionDecision':'ask' if decision=='ask' else 'deny','permissionDecisionReason':reason}}));return 0
    suffix=' Codex cannot convert this custom PreToolUse decision into a native ask prompt. The human must perform/authorize the operation through a separately approved native permission path or outside Codex; retrying the unchanged action through this hook remains denied.' if decision=='ask' else ''
    print(json.dumps({'hookSpecificOutput':{'hookEventName':'PreToolUse','permissionDecision':'deny','permissionDecisionReason':reason+suffix}}));return 0


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--adapter',choices=['claude','codex'],default='claude');ap.add_argument('--hook',choices=['pretool','config','session'],default='pretool');ap.add_argument('--simulate-tool');ap.add_argument('--simulate-command');ap.add_argument('--simulate-file');args=ap.parse_args()
    repo,policy=load_policy()
    if args.hook=='session':
        print(f"Agent Harness: {policy.get('project',{}).get('name','project')} | observed {observed_lifecycle(repo,policy)} | run python3 scripts/agent/status.py for details");return 0
    if args.simulate_tool:
        ti={'command':args.simulate_command} if args.simulate_command is not None else {'file_path':str((repo/(args.simulate_file or '')).resolve()),'content':''};data={'tool_name':args.simulate_tool,'tool_input':ti}
    else:
        try:data=json.load(sys.stdin)
        except Exception:data={}
    if args.hook=='config':
        if maintenance_marker(repo).exists():return 0
        src=data.get('source') or (data.get('hook_event_data') or {}).get('source')
        if src in {'project_settings','skills'}:print(json.dumps({'decision':'block','reason':'Project agent configuration/skills are managed controls. Change them through /ac-start-project or an explicitly approved Harness-maintenance task.'}))
        return 0
    tool=str(data.get('tool_name',''));inp=data.get('tool_input') or {};action=None;command=''
    if tool in {'Bash','PowerShell'}:command=str(inp.get('command',''));action=classify_command(command,policy)
    elif tool in {'Write','Edit','apply_patch'}:action=classify_file(repo,tool,inp,policy)
    elif tool.startswith('mcp__') and re.search(r'(?i)(create|update|delete|send|publish|merge|write|upload|deploy|apply|execute)',tool):action='network_write'
    if action=='destructive_database':
        safe,why=_destructive_environment_decision(command,policy)
        if not safe:return emit(args.adapter,'deny',why)
    decision=policy_decision(action,policy)
    return emit(args.adapter,decision,f'Project safety gate classified this operation as {action or "ordinary"}; policy decision: {decision}.')
if __name__=='__main__':raise SystemExit(main())
