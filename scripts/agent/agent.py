#!/usr/bin/env python3
# ac-start-project:v5-managed
from __future__ import annotations
import argparse,json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent));sys.dont_write_bytecode=True
from common import load_policy,procedure_status,set_task_profile,clear_task_profile,task_profile,infer_prompt_profile,record_release_evidence,load_release_evidence,record_review_evidence,load_review_evidence


def main():
    ap=argparse.ArgumentParser();sp=ap.add_subparsers(dest='cmd',required=True)
    p=sp.add_parser('procedure-ready');p.add_argument('--name',required=True)
    p=sp.add_parser('task-profile');p.add_argument('--set',dest='set_profile',choices=['task','feature','migration','release']);p.add_argument('--clear',action='store_true');p.add_argument('--show',action='store_true')
    p=sp.add_parser('hook-user-prompt');p.add_argument('--adapter',choices=['claude','codex'],default='claude')
    p=sp.add_parser('release-evidence');p.add_argument('--record');p.add_argument('--evidence');p.add_argument('--show',action='store_true')
    p=sp.add_parser('review-evidence');p.add_argument('--record');p.add_argument('--evidence');p.add_argument('--show',action='store_true')
    a=ap.parse_args();repo,pol=load_policy()
    if a.cmd=='procedure-ready':
        ok,problems=procedure_status(repo,pol,a.name)
        if ok:print('READY');return 0
        print('NOT_READY');[print('- '+x) for x in problems];return 2
    if a.cmd=='task-profile':
        if a.clear:clear_task_profile(repo);print('TASK_PROFILE_CLEARED');return 0
        if a.set_profile:set_task_profile(repo,a.set_profile,'explicit-cli');print('TASK_PROFILE='+a.set_profile);return 0
        v,src=task_profile(repo,pol);print(f'TASK_PROFILE={v} SOURCE={src}');return 0
    if a.cmd=='hook-user-prompt':
        try:d=json.load(sys.stdin)
        except Exception:d={}
        prompt=str(d.get('prompt') or d.get('user_prompt') or '')
        inferred=infer_prompt_profile(prompt)
        if inferred:set_task_profile(repo,inferred,'prompt-inference',str(d.get('session_id') or ''),prompt)
        # UserPromptSubmit stdout is context for Claude, so stay silent to avoid noisy prompt injection.
        return 0
    if a.cmd=='review-evidence':
        if a.show:
            print(json.dumps(load_review_evidence(repo),indent=2,sort_keys=True));return 0
        if not a.record or not a.evidence:print('review-evidence requires --record <review-name> and --evidence <grounded verification>',file=sys.stderr);return 2
        ok,msg=record_review_evidence(repo,pol,a.record,a.evidence)
        print(msg if ok else 'NOT_RECORDED: '+msg);return 0 if ok else 2
    if a.cmd=='release-evidence':
        if a.show:
            print(json.dumps(load_release_evidence(repo),indent=2,sort_keys=True));return 0
        if not a.record or not a.evidence:print('release-evidence requires --record <criterion-id> and --evidence <grounded verification>',file=sys.stderr);return 2
        ok,msg=record_release_evidence(repo,pol,a.record,a.evidence)
        print(msg if ok else 'NOT_RECORDED: '+msg);return 0 if ok else 2
    return 2
if __name__=='__main__':raise SystemExit(main())
