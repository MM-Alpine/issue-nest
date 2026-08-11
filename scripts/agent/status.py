#!/usr/bin/env python3
# ac-start-project:v5-managed
from __future__ import annotations
import sys
from pathlib import Path
sys.dont_write_bytecode=True
from common import load_policy,component_active,scripts_for,resolve_check_script,procedure_status,observed_lifecycle,task_profile,release_criterion_status


def _line(label,value):print(f"- {label}: {value}")


def main():
    repo,p=load_policy();proj=p.get('project') or {}
    print(f"{proj.get('name','Project')} Agent Harness\n"+'='*48)
    readiness=p.get('readiness') or {};dims=p.get('readinessDimensions') or {}
    print('\nReadiness:')
    _line('Operational level',readiness.get('level','UNKNOWN'))
    _line('Next level',readiness.get('nextLevel','UNKNOWN'))
    for key,label in [
        ('contextCompleteness','Context completeness'),('designReconciliation','Design reconciliation'),
        ('localEnforcement','Local enforcement'),('sharedEnforcement','Shared enforcement'),
        ('validationMaturity','Validation maturity'),('reviewCapability','Review capability'),
        ('autonomyReadiness','Autonomy readiness')]:
        _line(label,dims.get(key,'UNKNOWN'))
    for gap in readiness.get('gaps') or []:print('  gap: '+str(gap))

    print('\nRepository state:')
    _line('Design baseline lifecycle',proj.get('initialLifecycle','UNKNOWN'))
    _line('Observed repository state',observed_lifecycle(repo,p))
    prof,src=task_profile(repo,p);_line('Completion profile',f'{prof} ({src})')
    _line('Agent surfaces',', '.join(p.get('agentSurfaces',[]) or ['core only']))
    runtime=p.get('runtimeRequirements') or {};_line('Harness runtime',f"{runtime.get('description','Python 3')} | setup verification: {runtime.get('setupVerification','UNKNOWN')}")
    if 'codex' in p.get('agentSurfaces',[]):
        root_agents=repo/'AGENTS.md';root_bytes=root_agents.stat().st_size if root_agents.exists() else 0
        _line('Codex root context',f'{root_bytes} bytes')
        nested=p.get('codexNestedInstructions') or []
        if nested:
            print('  Scoped Codex context:')
            for rel in nested:
                q=repo/rel;size=q.stat().st_size if q.exists() else 0
                print(f'  - {rel}: {size} bytes; root+scope={root_bytes+size} bytes before any pre-existing ancestor override')

    print('\nControls:')
    for c in p.get('controls',[]):_line(c.get('name','control'),c.get('status','CONFIGURED'))

    print('\nReview capabilities:')
    reviews=p.get('reviewCapabilities') or {}
    if not reviews:_line('Review assessment','UNASSESSED')
    for name,item in reviews.items():
        req=', '.join(item.get('requiredProfiles') or []) or 'none'
        extra=f"; provider={item.get('provider')}" if item.get('provider') else ''
        _line(name,f"{item.get('status','UNASSESSED')}; required profiles={req}{extra}")

    print('\nShared/team enforcement:')
    shared=p.get('sharedEnforcement') or {}
    _line('Status',shared.get('status','UNASSESSED'))
    if shared.get('platform'):_line('Platform',shared.get('platform'))
    if shared.get('reason'):_line('Reason',shared.get('reason'))

    print('\nEnvironment safety:')
    env=p.get('environments')
    if isinstance(env,dict):
        _line('Known environments',', '.join(env.get('known') or []) or 'none')
        d=env.get('destructiveDatabase') or {};_line('Destructive DB explicit target required',bool(d.get('requireExplicitTarget',True)))
    else:_line('Environment model','NOT_CONFIGURED — environment-sensitive destructive actions fail closed')

    print('\nComponents and configured checks:')
    for c in p.get('components',[]):
        active=component_active(repo,c);name=c.get('name') or c.get('path','.')
        print(f"- {name}: {'ACTIVE' if active else 'NOT_YET_APPLICABLE'}"+(' [REQUIRED_FOR_RELEASE]' if c.get('requiredForRelease',True) else ''))
        if active:
            ss=scripts_for(repo,c)
            all_checks=[]
            for field in ['requiredChecks','featureChecks','migrationChecks','releaseChecks']:
                for chk in c.get(field) or []:
                    if chk not in all_checks:all_checks.append(chk)
            for chk in all_checks:
                configured=bool(resolve_check_script(ss,chk) or (c.get('checkCommands') or {}).get(chk))
                print(f"  {chk}: {'CONFIGURED' if configured else 'MISSING'}; current proof=NOT_RUN")

    baselines=((p.get('baselines') or {}).get('checks') or {})
    if baselines:
        print('\nKnown shared validation baselines:')
        for key,item in baselines.items():_line(key,f"{item.get('state','UNKNOWN')}; {item.get('reason','')}")

    drift=p.get('knownDrift') or []
    if drift:
        print('\nKnown drift:')
        for item in drift:_line(item.get('id','drift'),f"{item.get('resolutionClass','UNCLASSIFIED')} — {item.get('reason') or item.get('question','')}")

    criteria=(p.get('completionPolicy') or {}).get('releaseCriteria') or []
    if criteria:
        print('\nRelease/full-project criteria:')
        for criterion in criteria:
            ok,detail=release_criterion_status(repo,p,criterion)
            print(f"- {criterion.get('id')}: {'SATISFIED' if ok else 'PENDING'} [{criterion.get('kind')}] — {criterion.get('description','')}")
            if not ok:print('  '+detail)

    proc_caps=p.get('procedureCapabilities') or []
    if proc_caps:
        print('\nProcedure capability coverage:')
        for item in proc_caps:
            if not isinstance(item,dict):continue
            extra=f"; projection={item.get('projection')}" if item.get('projection') else ''
            _line(item.get('id','workflow'),f"{item.get('status','UNASSESSED')}; required={bool(item.get('required'))}{extra}")

    if p.get('procedures'):
        print('\nProject skills/procedures:')
        for proc in p['procedures']:
            ok,probs=procedure_status(repo,p,proc['name'])
            suffix=' HUMAN_ONLY' if proc.get('highImpact') or proc.get('invocation')=='user' else ''
            print(f"- {proc['name']}: {'READY' if ok else 'PREREQUISITES_PENDING'}{suffix}")
            for x in probs:print('  - '+x)

    print('\nRuntime verification:')
    if 'claude' in p.get('agentSurfaces',[]):print('- Claude: run /hooks and /status in a fresh Claude Code session to verify project hooks/settings are actually loaded.')
    if 'codex' in p.get('agentSurfaces',[]):print('- Codex: verify project trust and project hooks in the actual Codex runtime.')
    print('- Fresh-agent FA-1..FA-5 remains a separate acceptance test; generated files alone do not prove runtime behavior.')
    return 0
if __name__=='__main__':raise SystemExit(main())
