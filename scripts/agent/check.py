#!/usr/bin/env python3
# ac-start-project:v5-managed
from __future__ import annotations
import argparse,hashlib,json,re,sys
from pathlib import Path
sys.dont_write_bytecode=True
from common import (
    load_policy,safe_path,component_active,command_for_check,run,dependency_maps,current_package_manager,scripts_for,resolve_check_script,
    git_tracked,is_sensitive,version_spec_allowed,task_profile,cache_file,release_criterion_status,review_status
)

SECRET_PATTERNS=[
 re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
 re.compile(r'\bAKIA[0-9A-Z]{16}\b'),
 re.compile(r'(?i)\b(?:api[_-]?key|secret[_-]?key|password)\s*[:=]\s*["\']?[A-Za-z0-9_\-/+=]{20,}')
]
MANAGED_START='<!-- ac-start-project:v5-managed:start -->';MANAGED_END='<!-- ac-start-project:v5-managed:end -->'


def _sha(path:Path)->str:return hashlib.sha256(path.read_bytes()).hexdigest()
def _sha_text(text:str)->str:return hashlib.sha256(text.encode()).hexdigest()


def _managed_section(text:str)->str|None:
    a=text.find(MANAGED_START);b=text.find(MANAGED_END)
    if a<0 or b<a:return None
    b+=len(MANAGED_END)
    return text[a:b]


def _source_hash(path:Path,mode):
    if mode=='excludeManagedSection':
        text=path.read_text(encoding='utf-8',errors='replace')
        pat=re.compile(r'<!-- ac-start-project:v5-managed:start -->.*?<!-- ac-start-project:v5-managed:end -->\n?',re.S)
        return _sha_text(pat.sub('',text).strip())
    return _sha(path)


def source_drift(repo,policy,errors):
    for s in policy.get('sources',[]):
        try:p=safe_path(repo,s['path'])
        except Exception as e:errors.append(str(e));continue
        if not p.exists():errors.append(f"project source missing: {s['path']}");continue
        if s.get('sha256') and _source_hash(p,s.get('hashMode'))!=s['sha256']:errors.append(f"project source changed; rerun /ac-start-project before continuing: {s['path']}")


def control_integrity(repo,policy,errors):
    for rel,expected in (policy.get('managedHashes') or {}).items():
        try:p=safe_path(repo,rel)
        except Exception as e:errors.append(str(e));continue
        if not p.exists():errors.append(f'managed project control missing: {rel}');continue
        if _sha(p)!=expected:errors.append(f'managed project control changed outside /ac-start-project maintenance: {rel}')
    for rel,expected in (policy.get('managedSectionHashes') or {}).items():
        try:p=safe_path(repo,rel)
        except Exception as e:errors.append(str(e));continue
        if not p.exists():errors.append(f'managed instruction surface missing: {rel}');continue
        sec=_managed_section(p.read_text(encoding='utf-8',errors='replace'))
        if sec is None:errors.append(f'managed instruction section missing: {rel}');continue
        if _sha_text(sec)!=expected:errors.append(f'managed instruction section changed outside /ac-start-project maintenance: {rel}')


def native_surface_integrity(repo,policy,errors):
    surfaces=set(policy.get('agentSurfaces') or [])
    if 'claude' in surfaces:
        p=repo/'.claude/settings.json'
        try:d=json.loads(p.read_text(encoding='utf-8'))
        except Exception as e:errors.append(f'Claude project settings missing/invalid: {e}');d={}
        hooks=d.get('hooks') or {}
        def has(event,fragment,matcher_parts=()):
            for g in hooks.get(event,[]) if isinstance(hooks.get(event),list) else []:
                blob=json.dumps(g)
                if fragment not in blob:continue
                matcher=str(g.get('matcher','')) if isinstance(g,dict) else ''
                if all(x in matcher for x in matcher_parts):return True
            return False
        if not has('PreToolUse','scripts/agent/guard.py',('Bash','PowerShell','Edit','Write','mcp__')):errors.append('Claude PreToolUse safety hook missing or matcher weakened')
        if not has('Stop','scripts/agent/check.py'):errors.append('Claude Stop completion hook missing')
        if not has('UserPromptSubmit','scripts/agent/agent.py'):errors.append('Claude UserPromptSubmit task-profile hook missing')
        if not has('ConfigChange','scripts/agent/guard.py',('project_settings','skills')):errors.append('Claude ConfigChange protection hook missing')
        if not has('SessionStart','scripts/agent/guard.py'):errors.append('Claude SessionStart structural hook missing')
        deny=((d.get('permissions') or {}).get('deny') or [])
        for x in ['Read(./.env)','Read(./.env.*)','Read(./secrets/**)']:
            if x not in deny:errors.append(f'Claude sensitive read deny missing: {x}')
    if 'codex' in surfaces:
        p=repo/'.codex/hooks.json'
        try:d=json.loads(p.read_text(encoding='utf-8'))
        except Exception as e:errors.append(f'Codex project hooks missing/invalid: {e}');d={}
        hooks=d.get('hooks') or {}
        def hasx(event,fragment,matcher_parts=(),require_windows=False):
            for g in hooks.get(event,[]) if isinstance(hooks.get(event),list) else []:
                matcher=str(g.get('matcher','')) if isinstance(g,dict) else ''
                if not all(x in matcher for x in matcher_parts):continue
                for h in g.get('hooks',[]) if isinstance(g,dict) else []:
                    if fragment in json.dumps(h) and (not require_windows or h.get('commandWindows')):return True
            return False
        if not hasx('PreToolUse','scripts/agent/guard.py',('Bash','apply_patch','mcp__'),True):errors.append('Codex PreToolUse safety hook missing/weakened or Windows command override missing')
        if not hasx('Stop','scripts/agent/check.py',(),True):errors.append('Codex Stop completion hook missing or Windows command override missing')
        if not hasx('UserPromptSubmit','scripts/agent/agent.py',(),True):errors.append('Codex UserPromptSubmit task-profile hook missing or Windows command override missing')


def secret_hygiene(repo,policy,errors):
    tracked=git_tracked(repo)
    for rel in tracked:
        if is_sensitive(rel,policy.get('sensitivePaths',[])):errors.append(f'sensitive file is tracked by Git: {rel}')
    if '.claude/settings.local.json' in tracked:errors.append('.claude/settings.local.json is tracked; preserve the local file contents and untrack it only with an explicit Git index action (`git rm --cached`) after user authorization. Never delete the local file to make this gate green.')
    for rel in tracked:
        try:
            p=safe_path(repo,rel)
            if not p.is_file() or p.stat().st_size>1_000_000:continue
            txt=p.read_text(encoding='utf-8',errors='ignore')
        except Exception:continue
        if any(r.search(txt) for r in SECRET_PATTERNS):errors.append(f'possible secret material in tracked file: {rel}')


def _version_errors(name,actual:dict,approved:dict,kind:str,errors):
    for dep,constraint in approved.items():
        if dep not in actual:continue  # absence is a separate project/implementation concern, not version drift by itself
        ok,why=version_spec_allowed(actual[dep],constraint)
        if not ok:errors.append(f'{name}: {kind} dependency {dep} version {actual[dep]!r} violates approved constraint {constraint!r}: {why}')


def dependency_policy(repo,policy,errors):
    rejected=set(policy.get('rejectedDependencies',[]))
    for c in policy.get('components',[]):
        if not component_active(repo,c):continue
        pm=current_package_manager(repo,c);approved_pm=c.get('packageManager')
        if approved_pm and pm and pm!=approved_pm:errors.append(f"{c.get('name')}: package manager drift: approved {approved_pm}, observed {pm}")
        runtime,dev=dependency_maps(repo,c);bad=(set(runtime)|set(dev))&rejected
        if bad:errors.append(f"{c.get('name')}: rejected dependencies present: {', '.join(sorted(bad))}")
        allow_runtime=set(c.get('allowedRuntimeDependencies') or []);allow_dev=set(c.get('allowedDevDependencies') or [])
        if allow_runtime:
            extra=set(runtime)-allow_runtime
            if extra:errors.append(f"{c.get('name')}: unapproved runtime dependencies: {', '.join(sorted(extra))}")
        if allow_dev:
            extra=set(dev)-allow_dev
            if extra:errors.append(f"{c.get('name')}: unapproved dev dependencies: {', '.join(sorted(extra))}")
        if c.get('dependencySetMode')=='exact':
            missing_runtime=allow_runtime-set(runtime);missing_dev=allow_dev-set(dev)
            if missing_runtime:errors.append(f"{c.get('name')}: required approved runtime dependencies are missing: {', '.join(sorted(missing_runtime))}")
            if missing_dev:errors.append(f"{c.get('name')}: required approved dev dependencies are missing: {', '.join(sorted(missing_dev))}")
        _version_errors(c.get('name'),runtime,c.get('allowedRuntimeDependencyVersions') or {},'runtime',errors)
        _version_errors(c.get('name'),dev,c.get('allowedDevDependencyVersions') or {},'dev',errors)


def _checks_for_profile(c,profile):
    checks=list(c.get('requiredChecks') or [])
    if profile in {'feature','migration','release'}:checks += list(c.get('featureChecks') or [])
    if profile in {'migration','release'}:checks += list(c.get('migrationChecks') or [])
    if profile=='release':checks += list(c.get('releaseChecks') or [])
    return list(dict.fromkeys(checks))


def _manifest_package_name(repo,c):
    rel=c.get('manifest')
    if not rel:return None
    try:
        p=safe_path(repo,rel)
        if p.name!='package.json' or not p.exists():return None
        d=json.loads(p.read_text(encoding='utf-8'));name=d.get('name')
        return str(name) if name else None
    except Exception:return None

def _aggregate_covered_checks(repo,policy,component,check):
    """Return child checks proven to be executed by a successful root workspace script.

    This is deliberately conservative. It recognizes only exact, `&&`-chained workspace invocations.
    A failed aggregate is never reused because later child commands may not have executed.
    """
    if str(component.get('path') or '.')!='.':return []
    pm=(component.get('packageManager') or '').lower()
    if pm not in {'npm','pnpm','yarn'}:return []
    scripts=scripts_for(repo,component);script=resolve_check_script(scripts,check)
    if not script:return []
    body=str(scripts.get(script) or '').strip()
    if not body or '||' in body or ';' in body:return []
    segments=[' '.join(x.strip().split()) for x in body.split('&&') if x.strip()]
    covered=[]
    for child in policy.get('components',[]):
        if child is component or str(child.get('path') or '.')=='.':continue
        if (child.get('packageManager') or '').lower()!=pm:continue
        child_scripts=scripts_for(repo,child);child_script=resolve_check_script(child_scripts,check)
        if not child_script:continue
        pkg=_manifest_package_name(repo,child)
        if not pkg:continue
        expected=[]
        if pm=='npm':
            expected=[f'npm run --workspace {pkg} {child_script}',f'npm --workspace {pkg} run {child_script}',f'npm run -w {pkg} {child_script}']
        elif pm=='pnpm':
            expected=[f'pnpm --filter {pkg} {child_script}',f'pnpm --filter {pkg} run {child_script}']
        elif pm=='yarn':
            expected=[f'yarn workspace {pkg} {child_script}',f'yarn workspace {pkg} run {child_script}']
        if any(x in segments for x in expected):covered.append((child.get('name',child.get('path')),check))
    return covered


def _fingerprint(cmd,rc,out):
    text='\n'.join(x.strip() for x in out.splitlines() if x.strip())[-8000:]
    return hashlib.sha256((json.dumps(cmd,sort_keys=True)+f'|{rc}|'+text).encode()).hexdigest()


def _load_baseline(repo):
    p=repo/'.agent-cache/baseline.json'
    if not p.exists():return {}
    try:return json.loads(p.read_text(encoding='utf-8'))
    except Exception:return {}


def run_component_checks(repo,policy,profile,errors,results,record_baseline=False):
    baseline=_load_baseline(repo);newbase={'schemaVersion':'1','checks':{}};executed={};covered_success={}
    components=sorted(policy.get('components',[]),key=lambda c:(len(Path(str(c.get('path') or '.')).parts) if str(c.get('path') or '.')!='.' else 0,str(c.get('path') or '.')))
    for c in components:
        name=c.get('name',c.get('path','.'));active=component_active(repo,c)
        if not active:
            if profile=='release' and c.get('requiredForRelease',True):
                errors.append(f'{name}: component required for release/full-project completion is not scaffolded');results.append((name,'component','MISSING_REQUIRED_FOR_RELEASE'))
            else:results.append((name,'component','NOT_YET_APPLICABLE'))
            continue
        base=safe_path(repo,c.get('path','.'))
        for check in _checks_for_profile(c,profile):
            if (name,check) in covered_success:
                source=covered_success[(name,check)]
                results.append((name,check,f'PASS_COVERED_BY_{source}'))
                continue
            cmd,meta=command_for_check(repo,c,check)
            if not cmd:
                reason=meta or 'required command/script is missing or not safely executable'
                errors.append(f'{name}: required check {check!r} is missing/unavailable: {reason}');results.append((name,check,'MISSING'));continue
            exec_key=(str(base.resolve()),tuple(cmd));reused=exec_key in executed
            if reused:
                rc,out=executed[exec_key]
            else:
                rc,out=run(cmd,base,int(c.get('checkTimeoutSeconds',600)));executed[exec_key]=(rc,out)
            fp=_fingerprint(cmd,rc,out);key=f'{name}:{check}';newbase['checks'][key]={'command':cmd,'rc':rc,'fingerprint':fp}
            if rc==0:
                results.append((name,check,'PASS_REUSED' if reused else 'PASS'))
                for child_name,child_check in _aggregate_covered_checks(repo,policy,c,check):
                    covered_success[(child_name,child_check)]=f'{name}:{check}'
            else:
                prior=(baseline.get('checks') or {}).get(key)
                shared=((policy.get('baselines') or {}).get('checks') or {}).get(key) or {}
                if not record_baseline and prior and prior.get('rc')!=0 and prior.get('fingerprint')==fp:
                    results.append((name,check,'PREEXISTING_FAIL_LOCAL_BASELINE_REUSED' if reused else 'PREEXISTING_FAIL_LOCAL_BASELINE'));continue
                if not record_baseline and shared.get('state')=='KNOWN_FAILING' and shared.get('fingerprint')==fp:
                    results.append((name,check,'PREEXISTING_FAIL_SHARED_BASELINE_REUSED' if reused else 'PREEXISTING_FAIL_SHARED_BASELINE'));continue
                results.append((name,check,'FAIL_REUSED' if reused else 'FAIL'));errors.append(f'{name}: {check} failed ({" ".join(cmd)})\n{out[-4000:]}')
            if check=='coverage' and rc==0 and c.get('coverageMinimum') is not None:
                summary=base/(c.get('coverageSummaryPath') or 'coverage/coverage-summary.json')
                if not summary.exists():errors.append(f'{name}: coverage minimum {c["coverageMinimum"]}% cannot be proven because {summary.relative_to(repo)} is missing')
                else:
                    try:pct=float(json.loads(summary.read_text())['total']['lines']['pct'])
                    except Exception:pct=-1
                    if pct<float(c['coverageMinimum']):errors.append(f'{name}: line coverage {pct}% is below required {c["coverageMinimum"]}%')
    if record_baseline:
        cache=repo/'.agent-cache';cache.mkdir(parents=True,exist_ok=True);(cache/'baseline.json').write_text(json.dumps(newbase,indent=2,sort_keys=True)+'\n',encoding='utf-8')
    return newbase


def resolve_profile(repo,policy,requested,session_id=None):
    if requested!='auto':return requested,'explicit-argument'
    return task_profile(repo,policy,session_id)


def release_criteria(repo,policy,profile,errors,results):
    if profile!='release':return
    for criterion in (policy.get('completionPolicy') or {}).get('releaseCriteria') or []:
        ok,detail=release_criterion_status(repo,policy,criterion);cid=criterion.get('id','release-criterion')
        results.append(('release',cid,'PASS' if ok else 'MISSING'))
        if not ok:
            kind=criterion.get('kind');desc=criterion.get('description') or cid
            hint=' Record grounded evidence with `python3 -B scripts/agent/agent.py release-evidence --record '+cid+' --evidence "<what was verified>"` after actually performing the review.' if kind=='review_evidence' else ''
            errors.append(f'release criterion {cid!r} is not satisfied: {desc} ({detail}).'+hint)


def semantic_reviews(repo,policy,profile,errors,results):
    for name in sorted((policy.get('reviewCapabilities') or {})):
        ok,detail=review_status(repo,policy,name,profile)
        results.append(('review',name,'PASS' if ok else 'MISSING'))
        if not ok:
            errors.append(detail+'. Record grounded evidence with `python3 -B scripts/agent/agent.py review-evidence --record '+name+' --evidence "<what was actually reviewed>"` when the configured review has genuinely been performed; never fabricate a receipt.')


def run_checks(profile='task',record_baseline=False,session_id=None):
    repo,policy=load_policy();profile,profile_source=resolve_profile(repo,policy,profile,session_id);errors=[];results=[]
    source_drift(repo,policy,errors);control_integrity(repo,policy,errors);native_surface_integrity(repo,policy,errors);secret_hygiene(repo,policy,errors);dependency_policy(repo,policy,errors)
    run_component_checks(repo,policy,profile,errors,results,record_baseline);semantic_reviews(repo,policy,profile,errors,results);release_criteria(repo,policy,profile,errors,results)
    return repo,policy,profile,profile_source,errors,results


def _stop_state(repo):
    p=cache_file(repo,'stop-state.json')
    if not p.exists():return {}
    try:return json.loads(p.read_text(encoding='utf-8'))
    except Exception:return {}


def _save_stop_state(repo,data):
    p=cache_file(repo,'stop-state.json');p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(data,indent=2,sort_keys=True)+'\n',encoding='utf-8')


def _clear_stop_state(repo):
    p=cache_file(repo,'stop-state.json')
    if p.exists():p.unlink()


def _stop_failure_fingerprint(profile,errors):return hashlib.sha256((profile+'\n'+'\n'.join(errors)).encode()).hexdigest()


def _hook_failure(adapter,repo,policy,profile,errors,input_data):
    reason='Completion gate failed for profile '+profile+':\n- '+'\n- '.join(errors[:20])
    fp=_stop_failure_fingerprint(profile,errors);state=_stop_state(repo);session=str(input_data.get('session_id') or 'unknown');prev=state if state.get('sessionId')==session else {}
    count=int(prev.get('count',0))+1 if prev.get('fingerprint')==fp else 1
    budget=int((policy.get('completionPolicy') or {}).get('stopRetryBudget',3));_save_stop_state(repo,{'schemaVersion':'1','sessionId':session,'fingerprint':fp,'count':count,'profile':profile})
    if count>=budget:
        print(json.dumps({'continue':False,'stopReason':reason+f'\nThe same blocking result reached the retry budget ({count}/{budget}). Stop the autonomous loop and replan or request human help; do not weaken the gate.'}));return 0
    # A Stop hook already being active means Claude/Codex is in a continuation caused by this gate. We still block while under budget, but track the repeated fingerprint above.
    print(json.dumps({'decision':'block','reason':reason+f'\nRetry {count}/{budget}: fix the root cause and re-run validation.'}));return 0


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--profile',choices=['auto','task','feature','migration','release'],default='task');ap.add_argument('--adapter',choices=['claude','codex'],default='claude');ap.add_argument('--hook',choices=['stop']);ap.add_argument('--record-baseline',action='store_true');args=ap.parse_args()
    input_data={}
    if args.hook:
        try:input_data=json.load(sys.stdin)
        except Exception:input_data={}
    repo,policy,profile,profile_source,errors,results=run_checks(args.profile,args.record_baseline,str(input_data.get('session_id') or '') or None)
    if args.record_baseline:
        if errors:print('Baseline recorded with failing checks; failures remain visible and will only be tolerated later if their fingerprint is unchanged.')
        else:print('Passing validation baseline recorded.')
        for name,check,status in results:print(f'{name}: {check}: {status}')
        return 0
    if errors:
        if args.hook:return _hook_failure(args.adapter,repo,policy,profile,errors,input_data)
        print(f'Project completion checks FAILED (profile={profile}, source={profile_source}).',file=sys.stderr)
        for e in errors:print('- '+e,file=sys.stderr)
        for name,check,status in results:print(f'{name}: {check}: {status}')
        return 2
    _clear_stop_state(repo)
    if args.hook:return 0
    print(f'Project completion checks passed. profile={profile} source={profile_source}')
    for name,check,status in results:print(f'{name}: {check}: {status}')
    return 0
if __name__=='__main__':raise SystemExit(main())
