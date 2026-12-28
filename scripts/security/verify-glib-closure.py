#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Admit only the actual locked Linux metadata graph with the pinned upstream GLib build."""
import argparse
import importlib.util
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tomllib

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('glib_source', HERE/'verify-glib-source.py')
source=importlib.util.module_from_spec(spec);spec.loader.exec_module(source)
require=source.require
TARGET='x86_64-unknown-linux-gnu'
APP='apps/desktop/src-tauri'
REGISTRY='registry+https://github.com/rust-lang/crates.io-index'
FAMILY={'glib':'0.22.11','glib-macros':'0.22.11','glib-sys':'0.22.11','gobject-sys':'0.22.9',
        'gio':'0.22.11','gio-sys':'0.22.11','gdk':'0.19.0','gdk-sys':'0.19.0',
        'gtk':'0.19.0','gtk-sys':'0.19.0','webkit2gtk':'3.1.0','webkit2gtk-sys':'3.1.0',
        'tauri':'2.13.1','tauri-runtime':'2.13.1','tauri-runtime-wry':'2.14.0',
        'tauri-build':'2.8.1','tauri-plugin-dialog':'2.9.0','tauri-plugin-fs':'2.8.0',
        'wry':'0.58.2','tao':'0.38.0','sha2':'0.11.3'}
GLIB_CHECKSUM='c9c4cbf1972a07741ae5ce9b23a582a90efc69745fc713f8b037b8d962f604da'


def registry_manifest():
    home=Path(os.environ.get('CARGO_HOME',Path.home()/'.cargo'))
    return home/'registry/src/index.crates.io-1949cf8c6b5b557f'/('glib-'+FAMILY['glib'])/'Cargo.toml'


def environment(repository):
    forbidden=('RUSTFLAGS','CARGO_ENCODED_RUSTFLAGS','RUSTC_WRAPPER','RUSTC_WORKSPACE_WRAPPER','RUSTC','RUSTDOCFLAGS','CARGO_BUILD_RUSTFLAGS','CARGO_BUILD_TARGET','CARGO_UNSTABLE_BUILD_STD')
    require(not any(os.environ.get(key) for key in forbidden), 'injected Cargo/compiler flags')
    require(not any(k.startswith(('CARGO_SOURCE_','CARGO_REGISTRIES_')) for k in os.environ), 'injected Cargo source registry')
    checked=set()
    cargo_home=Path(os.environ.get('CARGO_HOME',Path.home()/'.cargo'))
    roots=[cargo_home,Path.home()/'.cargo']+[p/'.cargo' for p in [repository,*repository.parents]]
    for root in roots:
        for name in ('config','config.toml'):
            p=root/name
            if p in checked:continue
            checked.add(p)
            require(not p.exists() and not p.is_symlink(),f'unreviewed Cargo configuration: {p}')
    return dict(policy='no Cargo source/config overrides or injected compiler flags',sha256=source.sha(source.canonical([])))


def candidate(repository):
    return subprocess.check_output(['git','rev-parse','HEAD'],cwd=repository,text=True).strip()


# The application now uses upstream GLib. Neither of the older negative
# controls is an admissible application lock. Pin the complete, all-target
# Cargo resolution, including the registry checksums and every edge.
REVIEWED_LOCK_SHA = 'fda023462fe4f7d317a13a08d20c6c633425fdb876df56369056aa254905c7d5'
MANIFEST_SHA = '1f64e52523efe40d03fe86cd477dc5a67597b61cbd1eb7d7bb17a6e58e79e300'
CONTROL_COMMIT = '586f6b4e3c511997a12f0679337dbc8877912524'
CONTROL_MANIFEST_SHA = '83694d206358360f9d5e1dc83791f9e5073f81dd2528883b93658e58952c7c3d'
CONTROL_LOCK_SHA = '6f289f1dd62ede12dfa93a5f2b70f8c44358c4917943ea043a2f1f05eb5e50ce'
CONTROL_REGISTRY_SHA = 'c4d84e9a90d6f07fa58321edd49d6bc02471aa358bee3f692fe5a92fa460b220'


def control_files(repository):
    """Recover the last path-patched stack without executing its code."""
    def previous(name,digest):
        data=subprocess.check_output(['git','--no-replace-objects','show',CONTROL_COMMIT+':'+APP+'/'+name],cwd=repository)
        require(source.sha(data)==digest,'changed pre-upgrade '+name)
        return data
    return previous('Cargo.toml',CONTROL_MANIFEST_SHA),previous('Cargo.lock',CONTROL_LOCK_SHA)


def control_scope():
    # Keep the v2 transport role names, while recording which graph they denote.
    return dict(role='pre-upgrade-glib-registry',candidateSHA=CONTROL_COMMIT,
                patchedLockSHA256=CONTROL_LOCK_SHA,registryLockSHA256=CONTROL_REGISTRY_SHA,
                manifestSHA256=CONTROL_MANIFEST_SHA)


def control_metadata(repository,directory,read_metadata):
    """Resolve the prior pinned graph without running old source or build scripts."""
    manifest,lock=control_files(repository)
    app=directory/APP
    (app/'src').mkdir(parents=True)
    for name in ('src/lib.rs','src/main.rs','build.rs'):
        (app/name).touch()
    (app/'Cargo.toml').write_bytes(manifest)
    (app/'Cargo.lock').write_bytes(lock)
    shutil.copytree(repository/source.VENDOR,directory/source.VENDOR)
    command=['cargo','+1.101.0','metadata','--locked','--format-version','1',
             '--filter-platform',TARGET,'--manifest-path',str(app/'Cargo.toml')]
    metadata=json.loads(read_metadata(command))
    glib=[p for p in metadata['packages'] if p['name']=='glib']
    require(len(glib)==1 and glib[0]['source'] is None and glib[0]['version']=='0.18.5'
            and glib[0]['manifest_path']==str(directory/source.VENDOR/'Cargo.toml'),
            'wrong pre-upgrade GLib metadata')
    require((app/'Cargo.lock').read_bytes()==lock,'pre-upgrade control lock changed')
    return metadata,manifest,lock


def verify_lock(lock,repository):
    require(lock == (repository/APP/'Cargo.lock').read_bytes(),'stale lock hash')
    require(source.sha(lock)==REVIEWED_LOCK_SHA,'application lock differs from reviewed security update')
    require(source.sha((repository/APP/'Cargo.toml').read_bytes())==MANIFEST_SHA,'unreviewed native manifest')
    baseline=(repository/source.INPUTS/'original-registry-Cargo.lock').read_bytes()
    require(source.sha(baseline)==source.LOCK_SHA,'historical registry lock changed')
    packages=tomllib.loads(lock.decode())['package']
    for name,version in FAMILY.items():
        matches=[p for p in packages if p['name']==name]
        require(len(matches)==1 and matches[0]['version']==version and matches[0].get('source')==REGISTRY,
                'unexpected registry package '+name)
    glib=next(p for p in packages if p['name']=='glib')
    require(glib['checksum']==GLIB_CHECKSUM,'wrong upstream GLib checksum')
    require(all(p.get('source')==REGISTRY for p in packages if p['name']!='openfilm-desktop'),
            'non-registry application dependency')
    return source.sha(lock)


def verify_closure(metadata, lock, repository, source_evidence):
    repository=source.no_link_parents(Path(repository).absolute())
    fresh=source.verify_source(repository)
    require(fresh==source_evidence and fresh['linuxModesVerified'],'source evidence mismatch or Linux modes missing')
    config=environment(repository)
    lock_hash=verify_lock(lock,repository)
    require(metadata.get('version')==1,'unsupported metadata version')
    require(metadata.get('target',TARGET)==TARGET,'wrong target')
    app=repository/APP
    require(Path(metadata['workspace_root']).resolve()==app.resolve(),'wrong workspace/manifest root')
    packages=metadata['packages'];resolve=metadata['resolve'];nodes=resolve['nodes']
    by_id={p['id']:p for p in packages};by_node={n['id']:n for n in nodes}
    require(len(by_id)==len(packages) and len(by_node)==len(nodes),'duplicate package/resolve identity')
    locked={(p['name'],p['version'],p.get('source')) for p in tomllib.loads(lock.decode())['package']}
    identities={(p['name'],p['version'],p['source']) for p in packages}
    require(len(identities)==len(packages) and identities<=locked,'unlocked or duplicate metadata package')
    root=resolve['root'];require(root in by_id and root in by_node,'missing root resolve node')
    root_package=by_id[root]
    require(root_package['name']=='openfilm-desktop' and root_package['version']=='1.0.0','wrong root package')
    require(source.no_link_parents(Path(root_package['manifest_path']))==app/'Cargo.toml','wrong root manifest')
    require(root in metadata['workspace_members'] and len(metadata['workspace_members'])==1,'alternate workspace roots')
    reached=set();edges=[];pending=[root]
    while pending:
        identity=pending.pop()
        if identity in reached:continue
        require(identity in by_node and identity in by_id,'missing resolve node/package')
        reached.add(identity)
        for dep in by_node[identity]['deps']:
            require(dep['pkg'] in by_id and dep['pkg'] in by_node,'missing dependency node')
            edges.append(dict(parent=identity,package=dep['pkg'],kinds=dep['dep_kinds']))
            pending.append(dep['pkg'])
    require(reached==set(by_id)==set(by_node),'unreachable or missing package in Linux closure')
    family={}
    for name,version in FAMILY.items():
        matches=[p for p in packages if p['name']==name]
        require(len(matches)==1 and matches[0]['version']==version,f'foreign or duplicate {name} family')
        p=matches[0];require(p['id'] in reached,f'{name} absent from actual closure')
        if name=='glib':
            path=source.no_link_parents(Path(p['manifest_path']))
            require(p['source']==REGISTRY and path==registry_manifest(),'GLib not the reviewed registry dependency')
        else:
            require(p['source']=='registry+https://github.com/rust-lang/crates.io-index',f'foreign family source: {name}')
        family[name]=dict(packageID=p['id'],version=version,source=p['source'],features=sorted(by_node[p['id']]['features']))
    glib=next(p for p in packages if p['name']=='glib')
    return dict(schemaVersion=1,verified=True,target=TARGET,rootPackageID=root,
                glib=dict(packageID=glib['id'],version=glib['version'],source=glib['source'],manifest=str(registry_manifest()),checksum=GLIB_CHECKSUM,features=sorted(by_node[glib['id']]['features'])),
                family=family,edges=edges,reachablePackages=sorted(reached),lockSHA256=lock_hash,
                sourceSHA256=source.sha(source.canonical(fresh)),patchedTreeSHA256=fresh['patchedTreeSHA256'],
                manifestSHA256=source.sha((app/'Cargo.toml').read_bytes()),config=config,
                metadataSHA256=source.sha(source.canonical(metadata)))


def reachability(metadata):
    findings=[]
    for package in metadata['packages']:
        root=Path(package['manifest_path']).parent
        if root.is_dir():
            for path in sorted(root.rglob('*.rs')):
                if path.is_symlink() or not path.is_file():continue
                for number,line in enumerate(path.read_text(errors='replace').splitlines(),1):
                    if 'VariantStrIter' in line or 'array_iter_str' in line:
                        findings.append(dict(packageID=package['id'],file=path.relative_to(root).as_posix(),line=number,text=line))
    return dict(scope='exact fetched metadata package source text; text matches do not prove binary reachability or absence',findings=findings)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('metadata','lock','source','repository','output'):parser.add_argument('--'+name,required=True,type=Path)
    args=parser.parse_args();args.output.unlink(missing_ok=True)
    try:
        metadata=json.loads(args.metadata.read_bytes())
        evidence=verify_closure(metadata,args.lock.read_bytes(),args.repository,json.loads(args.source.read_bytes()))
        evidence['candidateSHA']=candidate(args.repository)
        evidence['reachability']=reachability(metadata)
        args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_bytes(source.canonical(evidence))
    except (ValueError,OSError,KeyError,TypeError,subprocess.SubprocessError) as exc:
        print(f'GLib closure refused: {exc}',file=sys.stderr);return 1
    print('Verified locked Linux GLib source closure.');return 0

if __name__=='__main__':sys.exit(main())
