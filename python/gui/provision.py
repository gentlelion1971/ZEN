"""Download allowlisted, immutable model snapshots; never execute model code."""
import argparse, json, pathlib, shutil
from huggingface_hub import HfApi, snapshot_download
MODELS = {
    'showui': ('showlab/ShowUI-2B', 'f8b478dcec763fa4412e61ed2dd836efdb996c5c'),
    'gui-owl': ('mPLUG/GUI-Owl-1.5-4B-Instruct', 'ffc0dfb0fc64f4162cc37bf184b64945f4e1ea7a'),
    'ui-tars': ('ByteDance-Seed/UI-TARS-1.5-7B', 'ba8f9f6e9e1c1182b31f8dfb5157029c053be66e'),
}
PATTERNS = ('*.json', '*.safetensors', '*.txt', '*.model', '*.jinja', '*.tiktoken')
def main():
    p=argparse.ArgumentParser(); p.add_argument('provider',choices=MODELS); p.add_argument('destination'); args=p.parse_args()
    repo,rev=MODELS[args.provider]; dest=pathlib.Path(args.destination).resolve(); dest.mkdir(parents=True,exist_ok=True)
    info=HfApi().model_info(repo,revision=rev,files_metadata=True,token=False)
    files=[f for f in info.siblings if f.rfilename.endswith(PATTERNS)]
    if not files or not any(f.rfilename.endswith('.safetensors') for f in files): raise RuntimeError('No safe weights found at pinned revision')
    if any(f.size is None for f in files): raise RuntimeError('Repository does not provide file sizes')
    total=sum(f.size for f in files); need=sum(f.size for f in files if not (dest/f.rfilename).is_file() or (dest/f.rfilename).stat().st_size!=f.size)
    if shutil.disk_usage(dest).free < need+2*1024**3: raise RuntimeError(f'Insufficient storage: need {need+2*1024**3} bytes')
    snapshot_download(repo_id=repo,revision=rev,local_dir=dest,allow_patterns=[f.rfilename for f in files],token=False)
    if any(not (dest/f.rfilename).is_file() or (dest/f.rfilename).stat().st_size!=f.size for f in files): raise RuntimeError('Incomplete model download')
    (dest/'openbuddy-model.json').write_text(json.dumps(dict(provider=args.provider,repo=repo,revision=rev,bytes=total)),encoding='utf8')
    print(json.dumps(dict(provider=args.provider,repo=repo,revision=rev,bytes=total)),flush=True)
if __name__=='__main__': main()
