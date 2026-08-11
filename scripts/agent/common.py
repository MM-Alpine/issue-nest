#!/usr/bin/env python3
# ac-start-project:v5-managed
from __future__ import annotations
import fnmatch, json, os, re, shlex, subprocess, sys
from pathlib import Path

POLICY_FILE='agent-policy.json'
CACHE_DIR='.agent-cache'
CHECK_ALIASES={
    'test':['test'], 'build':['build'], 'lint':['lint'], 'typecheck':['typecheck','type-check','check'],
    'coverage':['test:coverage','coverage'], 'integration':['test:integration','integration'], 'validate':['validate','check'],
    'format':['format','fmt']
}
TRIVIAL_SCRIPT_RE=re.compile(r'^\s*(?:true|false|exit\s+0|echo\b.*|printf\b.*)\s*$',re.I|re.S)
ENV_EXAMPLE_NAMES={'.env.example','.env.sample','.env.template'}
PROFILE_ORDER={'task':0,'feature':1,'migration':2,'release':3}


def repo_root(start: Path|None=None)->Path:
    candidates=[]
    p=(start or Path.cwd()).resolve()
    if p.is_file():p=p.parent
    candidates.append(p)
    try:candidates.append(Path(__file__).resolve().parents[2])
    except Exception:pass
    seen=set()
    for base in candidates:
        for q in [base,*base.parents]:
            if q in seen:continue
            seen.add(q)
            if (q/POLICY_FILE).is_file(): return q
    raise RuntimeError(f'{POLICY_FILE} not found from {p} or generated-script location')


def load_policy(repo:Path|None=None)->tuple[Path,dict]:
    repo=repo_root(repo) if repo else repo_root()
    try:d=json.loads((repo/POLICY_FILE).read_text(encoding='utf-8'))
    except Exception as e: raise RuntimeError(f'invalid {POLICY_FILE}: {e}') from e
    if str(d.get('schemaVersion'))!='5.2': raise RuntimeError(f'unsupported {POLICY_FILE} schemaVersion: {d.get("schemaVersion")}')
    return repo,d


def safe_path(repo:Path, rel:str|Path)->Path:
    rp=Path(rel)
    p=(repo/rp).resolve() if not rp.is_absolute() else rp.resolve()
    try:p.relative_to(repo.resolve())
    except ValueError as e: raise RuntimeError(f'path escapes repository: {rel}') from e
    return p


def norm_rel(rel:str)->str:
    rel=rel.replace('\\','/')
    return rel[2:] if rel.startswith('./') else rel.lstrip('/')


def match_any(rel:str, patterns:list[str])->bool:
    rel=norm_rel(rel)
    return any(fnmatch.fnmatch(rel,norm_rel(p)) for p in patterns)


def is_sensitive(rel:str, patterns:list[str])->bool:
    rel=norm_rel(rel)
    if Path(rel).name in ENV_EXAMPLE_NAMES:return False
    return match_any(rel,patterns)


def relpath(repo:Path,path:str|Path)->str|None:
    try:return str(Path(path).resolve().relative_to(repo.resolve())).replace('\\','/')
    except Exception:return None


def component_active(repo:Path,c:dict)->bool:
    marker=c.get('marker')
    if not marker:return False
    try:return safe_path(repo,marker).exists()
    except RuntimeError:return False


def observed_lifecycle(repo:Path,policy:dict)->str:
    components=policy.get('components') or []
    active=[c for c in components if component_active(repo,c)]
    if not active:
        baseline=(policy.get('project') or {}).get('initialLifecycle','UNKNOWN')
        return baseline if baseline in {'EMPTY','REQUIREMENTS_ONLY'} else 'NO_COMPONENT_MARKERS_ACTIVE'
    if len(active)<len([c for c in components if c.get('requiredForRelease',True)]):return 'PARTIALLY_SCAFFOLDED'
    return 'SCAFFOLDED_OR_IMPLEMENTED'


def package_json(repo:Path,c:dict)->dict:
    manifest=c.get('manifest') or str(Path(c.get('path','.'))/'package.json')
    try:p=safe_path(repo,manifest)
    except RuntimeError:return {}
    if not p.exists() or p.name!='package.json':return {}
    try:return json.loads(p.read_text(encoding='utf-8'))
    except Exception:return {}


def scripts_for(repo:Path,c:dict)->dict:
    d=package_json(repo,c)
    return d.get('scripts',{}) if isinstance(d.get('scripts'),dict) else {}


def dependency_maps(repo:Path,c:dict)->tuple[dict[str,str],dict[str,str]]:
    d=package_json(repo,c)
    runtime={str(k):str(v) for k,v in (d.get('dependencies') or {}).items()} if isinstance(d.get('dependencies'),dict) else {}
    dev={str(k):str(v) for k,v in (d.get('devDependencies') or {}).items()} if isinstance(d.get('devDependencies'),dict) else {}
    return runtime,dev


def dependency_sets(repo:Path,c:dict)->tuple[set[str],set[str]]:
    runtime,dev=dependency_maps(repo,c);return set(runtime),set(dev)


def _first_numeric_version(spec:str)->tuple[int,int|None,int|None]|None:
    # Ignore protocols/paths/URLs. These require exact policy matching instead of semver inference.
    if re.search(r'(?i)(git\+|https?://|file:|workspace:|link:|github:)',spec):return None
    m=re.search(r'(?<!\d)(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?',spec)
    if not m:return None
    def part(x):return None if x in (None,'x','X','*') else int(x)
    return int(m.group(1)),part(m.group(2)),part(m.group(3))


def version_spec_allowed(actual:str, approved)->tuple[bool,str]:
    """Conservatively validate a manifest declaration against an approved constraint.

    Supported approved forms: exact specs, `latest`/`*`, major `5`/`5.x`, major-minor `5.2.x`,
    caret/tilde semver families, or an array of accepted constraints. Unsupported forms fail closed.
    """
    if isinstance(approved,list):
        reasons=[]
        for a in approved:
            ok,why=version_spec_allowed(actual,a)
            if ok:return True,why
            reasons.append(why)
        return False,'; '.join(reasons)
    if not isinstance(approved,str) or not approved.strip():return False,'approved version constraint is missing/invalid'
    a=approved.strip();x=str(actual).strip()
    if a in {'*','latest'}:return True,f'{a} permits any declared version'
    if x==a:return True,'exact approved declaration'
    av=_first_numeric_version(a); xv=_first_numeric_version(x)
    if av is None or xv is None:
        return False,f'cannot safely prove {x!r} satisfies approved constraint {a!r}'
    amaj,amin,apat=av;xmaj,xmin,xpat=xv
    # Bare major and x-wildcards constrain the major.
    if re.fullmatch(r'\d+(?:\.x|\.\*)?',a,re.I):
        return (xmaj==amaj),f'declared major {xmaj}; approved major {amaj}'
    if re.fullmatch(r'\d+\.\d+\.(?:x|\*)',a,re.I):
        return (xmaj==amaj and xmin==amin),f'declared {xmaj}.{xmin}; approved {amaj}.{amin}.x'
    if a.startswith('^'):
        # Conservative npm-style family check. For normal >=1.0.0 project constraints, same major is required.
        if amaj>0:return (xmaj==amaj),f'declared major {xmaj}; approved caret major {amaj}'
        return (xmaj==amaj and xmin==amin),f'declared {xmaj}.{xmin}; approved zero-major caret family {amaj}.{amin}'
    if a.startswith('~'):
        return (xmaj==amaj and xmin==amin),f'declared {xmaj}.{xmin}; approved tilde family {amaj}.{amin}'
    # Exact numeric approved versions are intentionally strict: a broader range is not silently accepted.
    if re.fullmatch(r'\d+(?:\.\d+){1,2}',a):return False,f'declaration {x!r} is not exact approved version {a!r}'
    return False,f'unsupported approved version constraint {a!r}; cannot safely verify'


def resolve_check_script(scripts:dict,check:str)->str|None:
    for name in CHECK_ALIASES.get(check,[check]):
        if name in scripts:return name
    return None


def package_script_command(c:dict,script_name:str)->list[str]:
    pm=(c.get('packageManager') or '').lower()
    if pm=='npm':return ['npm','test'] if script_name=='test' else ['npm','run',script_name]
    if pm=='pnpm':return ['pnpm',script_name]
    if pm=='yarn':return ['yarn',script_name]
    if pm=='bun':return ['bun','run',script_name]
    return []


def explicit_check_command(c:dict,check:str)->list[str]:
    spec=(c.get('checkCommands') or {}).get(check)
    if not spec:return []
    if isinstance(spec,list) and all(isinstance(x,str) and x for x in spec):return list(spec)
    if isinstance(spec,dict):
        argv=spec.get('argv')
        if isinstance(argv,list) and all(isinstance(x,str) and x for x in argv):return list(argv)
    if isinstance(spec,str):
        if re.search(r'[;&|<>`$()]',spec):return []
        try:return shlex.split(spec)
        except ValueError:return []
    return []


def command_for_check(repo:Path,c:dict,check:str)->tuple[list[str],str|None]:
    explicit=explicit_check_command(c,check)
    if explicit:return explicit,None
    scripts=scripts_for(repo,c)
    script=resolve_check_script(scripts,check)
    if not script:return [],None
    body=str(scripts.get(script,''))
    if TRIVIAL_SCRIPT_RE.match(body):return [],f'trivial/bypass script {script}: {body!r}'
    return package_script_command(c,script),script


def run(cmd:list[str],cwd:Path,timeout:int=600)->tuple[int,str]:
    if not cmd:return 127,'empty command'
    try:
        p=subprocess.run(cmd,cwd=str(cwd),text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=timeout)
        return p.returncode,p.stdout
    except subprocess.TimeoutExpired as e:
        out=e.stdout.decode(errors='replace') if isinstance(e.stdout,bytes) else (e.stdout or '')
        return 124,out+f'\nTIMEOUT after {timeout}s'
    except FileNotFoundError as e:return 127,str(e)


def cache_file(repo:Path,name:str)->Path:
    return safe_path(repo,Path(CACHE_DIR)/name)


def set_task_profile(repo:Path,profile:str,source:str='explicit',session_id:str|None=None,prompt:str|None=None):
    if profile not in PROFILE_ORDER:raise ValueError(f'unsupported task profile: {profile}')
    p=cache_file(repo,'task-context.json');p.parent.mkdir(parents=True,exist_ok=True)
    data={'schemaVersion':'1','profile':profile,'source':source}
    if session_id:data['sessionId']=session_id
    if prompt:data['promptExcerpt']=prompt[:500]
    p.write_text(json.dumps(data,indent=2,sort_keys=True)+'\n',encoding='utf-8')


def clear_task_profile(repo:Path):
    p=cache_file(repo,'task-context.json')
    if p.exists():p.unlink()


def load_release_evidence(repo:Path)->dict:
    p=cache_file(repo,'release-evidence.json')
    if not p.exists():return {'schemaVersion':'1','criteria':{}}
    try:
        d=json.loads(p.read_text(encoding='utf-8'))
        if isinstance(d,dict) and isinstance(d.get('criteria'),dict):return d
    except Exception:pass
    return {'schemaVersion':'1','criteria':{}}


def record_release_evidence(repo:Path,policy:dict,criterion_id:str,evidence_text:str,source:str='agent-review')->tuple[bool,str]:
    criteria=(policy.get('completionPolicy') or {}).get('releaseCriteria') or []
    criterion=next((x for x in criteria if isinstance(x,dict) and x.get('id')==criterion_id),None)
    if not criterion:return False,f'unknown release criterion: {criterion_id}'
    if criterion.get('kind')!='review_evidence':return False,f'{criterion_id} is deterministic and cannot be manually attested'
    evidence_text=str(evidence_text or '').strip()
    if len(evidence_text)<12:return False,'release review evidence must describe what was actually verified'
    d=load_release_evidence(repo);d.setdefault('criteria',{})[criterion_id]={'evidence':evidence_text,'source':source}
    p=cache_file(repo,'release-evidence.json');p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(d,indent=2,sort_keys=True)+'\n',encoding='utf-8')
    return True,'RECORDED'


def release_criterion_status(repo:Path,policy:dict,criterion:dict)->tuple[bool,str]:
    kind=criterion.get('kind');cid=criterion.get('id','criterion')
    try:
        if kind=='path_exists':
            p=safe_path(repo,criterion['path']);return p.is_file(),f"path exists: {criterion['path']}"
        if kind=='dir_nonempty':
            p=safe_path(repo,criterion['path']);return p.is_dir() and any(p.iterdir()),f"directory non-empty: {criterion['path']}"
        if kind=='script_exists':
            comp=next((x for x in policy.get('components',[]) if x.get('name')==criterion.get('component')),None)
            if not comp:return False,f"unknown component: {criterion.get('component')}"
            ss=scripts_for(repo,comp);name=resolve_check_script(ss,str(criterion.get('script',''))) or (criterion.get('script') if criterion.get('script') in ss else None)
            return bool(name),f"script exists: {criterion.get('component')}:{criterion.get('script')}"
        if kind=='review_evidence':
            item=(load_release_evidence(repo).get('criteria') or {}).get(cid) or {};ev=str(item.get('evidence') or '').strip()
            return (True,f'review evidence recorded: {cid}') if ev else (False,f'review evidence missing: {cid}')
    except (KeyError,RuntimeError) as e:return False,str(e)
    return False,f'unsupported release criterion kind: {kind}'




def load_review_evidence(repo:Path)->dict:
    p=cache_file(repo,'review-evidence.json')
    if not p.exists():return {'schemaVersion':'1','reviews':{}}
    try:
        d=json.loads(p.read_text(encoding='utf-8'))
        if isinstance(d,dict) and isinstance(d.get('reviews'),dict):return d
    except Exception:pass
    return {'schemaVersion':'1','reviews':{}}


def record_review_evidence(repo:Path,policy:dict,review_name:str,evidence_text:str,source:str='agent-review')->tuple[bool,str]:
    reviews=policy.get('reviewCapabilities') or {};item=reviews.get(review_name)
    if not isinstance(item,dict):return False,f'unknown review capability: {review_name}'
    if item.get('status')!='CONFIGURED':return False,f'{review_name} is not configured'
    evidence_text=str(evidence_text or '').strip()
    if len(evidence_text)<12:return False,'review evidence must describe what was actually verified'
    d=load_review_evidence(repo);d.setdefault('reviews',{})[review_name]={'evidence':evidence_text,'source':source}
    p=cache_file(repo,'review-evidence.json');p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(d,indent=2,sort_keys=True)+'\n',encoding='utf-8')
    return True,'RECORDED'


def review_status(repo:Path,policy:dict,name:str,profile:str)->tuple[bool,str]:
    item=(policy.get('reviewCapabilities') or {}).get(name)
    if not isinstance(item,dict):return True,'not declared'
    req=item.get('requiredProfiles') or []
    if profile not in req:return True,'not required for profile'
    status=item.get('status')
    if status=='NOT_APPLICABLE':return True,'not applicable'
    if status=='MISSING':return False,f'{name} capability is required for {profile} but is missing'
    if status!='CONFIGURED':return False,f'{name} capability has invalid/unassessed status: {status}'
    mode=item.get('evidenceMode','review_evidence')
    if mode=='none':return True,'configured without local evidence receipt requirement'
    if mode=='external':
        evidence_path=str(item.get('evidencePath') or '').strip()
        if not evidence_path:return False,f'{name} is configured as external review but has no durable evidencePath; local completion cannot prove the review occurred'
        try:q=safe_path(repo,evidence_path)
        except Exception as e:return False,f'{name} external evidence path is invalid: {e}'
        return (True,f'external review evidence present: {evidence_path}') if q.exists() else (False,f'{name} external review evidence missing: {evidence_path}')
    ev=(load_review_evidence(repo).get('reviews') or {}).get(name) or {}
    return (True,f'review evidence recorded: {name}') if str(ev.get('evidence') or '').strip() else (False,f'review evidence missing: {name}')

def task_profile(repo:Path,policy:dict,session_id:str|None=None)->tuple[str,str]:
    """Resolve the active completion profile, scoped to the calling session.

    `.agent-cache/task-context.json` is shared repository state, but a profile inferred from one
    session's prompt must never govern a different session's completion gate: an unrelated later
    session would otherwise inherit an escalated profile and block on criteria that have nothing to
    do with its own work. When the caller knows its session id, a record owned by another session is
    ignored in favour of the policy default. Callers that cannot know the session (diagnostics such as
    `agent.py task-profile` and `status.py`) still report the stored value, but annotate the owning
    session so a foreign record is visible rather than silently authoritative.
    """
    p=cache_file(repo,'task-context.json')
    if p.exists():
        try:
            d=json.loads(p.read_text(encoding='utf-8'));v=d.get('profile')
            if v in PROFILE_ORDER:
                owner=str(d.get('sessionId') or '')
                foreign=bool(session_id and owner and owner!=str(session_id))
                if not foreign:
                    src=str(d.get('source') or 'task-context')
                    if not session_id and owner:src=f'{src} (session {owner[:8]})'
                    return v,src
        except Exception:pass
    cp=policy.get('completionPolicy') or {};v=cp.get('defaultStopProfile','task')
    return (v if v in PROFILE_ORDER else 'task'),'policy-default'


def infer_prompt_profile(prompt:str)->str|None:
    s=' '.join(str(prompt or '').lower().split())
    if not s:return None
    if re.search(r'\b(migration|schema migration|database migration|migrate database)\b',s) and re.search(r'\b(implement|create|change|run|verify|fix|update)\b',s):return 'migration'
    full_scope=bool(re.search(r'\b(whole|complete|entire|full|end[- ]to[- ]end|e2e)\b',s) and re.search(r'\b(project|application|app|repository|repo|system)\b',s))
    delivery=bool(re.search(r'\b(implement|build|finish|complete|deliver|prepare|develop)\b',s))
    if (full_scope and delivery) or re.search(r'\b(release|submission readiness|final delivery)\b',s):return 'release'
    if delivery and re.search(r'\b(feature|endpoint|screen|module|workflow)\b',s):return 'feature'
    return None


def typed_prerequisite(repo:Path,policy:dict,pre:dict)->tuple[bool,str]:
    t=pre.get('type')
    try:
        if t=='component_active':
            comp=next((x for x in policy.get('components',[]) if x.get('name')==pre.get('component')),None)
            if not comp:return False,f"unknown component: {pre.get('component')}"
            return component_active(repo,comp),f"component active: {pre.get('component')}"
        if t=='path_exists':
            p=safe_path(repo,pre['path']);return p.exists(),f"path exists: {pre['path']}"
        if t=='dir_nonempty':
            p=safe_path(repo,pre['path']);ok=p.is_dir() and any(p.iterdir());return ok,f"directory non-empty: {pre['path']}"
        if t=='script_exists':
            comp=next((x for x in policy.get('components',[]) if x.get('name')==pre.get('component')),None)
            if not comp:return False,f"unknown component: {pre.get('component')}"
            scripts=scripts_for(repo,comp);name=resolve_check_script(scripts,str(pre.get('script',''))) or (pre.get('script') if pre.get('script') in scripts else None)
            return bool(name),f"script exists: {pre.get('component')}:{pre.get('script')}"
        if t=='check_available':
            comp=next((x for x in policy.get('components',[]) if x.get('name')==pre.get('component')),None)
            if not comp:return False,f"unknown component: {pre.get('component')}"
            cmd,_=command_for_check(repo,comp,str(pre.get('check','')))
            return bool(cmd),f"check available: {pre.get('component')}:{pre.get('check')}"
        if t=='file_contains':
            p=safe_path(repo,pre['path']);txt=p.read_text(encoding='utf-8',errors='replace') if p.exists() else ''
            return str(pre.get('text','')) in txt,f"file contains required text: {pre['path']}"
        if t=='environment_known':
            return isinstance(policy.get('environments'),dict) and bool(policy.get('environments',{}).get('known')), 'environment boundaries declared'
        if t=='approval_at_action':return True,'approval is enforced on the actual high-impact tool call'
    except (KeyError,RuntimeError) as e:return False,str(e)
    return False,f'unsupported prerequisite type: {t}'


def procedure_status(repo:Path,policy:dict,name:str)->tuple[bool,list[str]]:
    proc=next((p for p in policy.get('procedures',[]) if p.get('name')==name),None)
    if not proc:return False,[f'unknown procedure: {name}']
    problems=[]
    for pre in proc.get('prerequisites',[]):
        if not isinstance(pre,dict):problems.append('invalid untyped prerequisite');continue
        ok,msg=typed_prerequisite(repo,policy,pre)
        if not ok:problems.append(msg)
    return not problems,problems


def git_tracked(repo:Path)->list[str]:
    if not (repo/'.git').exists():return []
    rc,out=run(['git','ls-files','-z'],repo,30)
    return [x for x in out.split('\x00') if x] if rc==0 else []


def git_changed(repo:Path)->list[str]:
    if not (repo/'.git').exists():return []
    rc,out=run(['git','status','--porcelain=v1','-z','--untracked-files=all'],repo,30)
    if rc!=0:return []
    rows=[x for x in out.split('\x00') if x];res=[]
    for row in rows:
        if len(row)>=4:res.append(row[3:])
    return res


def current_package_manager(repo:Path,c:dict)->str|None:
    try:base=safe_path(repo,c.get('path','.'))
    except RuntimeError:return None
    locks={'pnpm':'pnpm-lock.yaml','yarn':'yarn.lock','npm':'package-lock.json','bun':'bun.lockb'}
    hits=[pm for pm,f in locks.items() if (base/f).exists()]
    d=package_json(repo,c);field=d.get('packageManager')
    if isinstance(field,str) and field.split('@',1)[0] in locks:return field.split('@',1)[0]
    return hits[0] if len(hits)==1 else (hits[0] if hits else None)


def print_json(data:dict):sys.stdout.write(json.dumps(data,separators=(',',':'))+'\n')
