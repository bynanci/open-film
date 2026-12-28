# SPDX-License-Identifier: Apache-2.0
import copy
import importlib.util
import json
from pathlib import Path
import unittest
import subprocess
import sys
import tempfile
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('admission',HERE/'native-admission.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.registry=json.loads((HERE/'fixtures/observed-0.22.2-registry-20261228.stdout').read_bytes())
        self.actual=json.loads((HERE/'fixtures/observed-0.22.2-actual-path-patched.stdout').read_bytes())
        self.historical=json.loads((HERE/'fixtures/observed-0.22.2-historical.stdout').read_bytes())
        self.original=m.parse_raw((HERE/'fixtures/observed-0.22.2-historical-20261228.stdout').read_bytes())

    def fixture(self):
        # Synthetic eligible protocol case. Never a checked-in successful scan.
        current=copy.deepcopy(self.registry)
        actual=copy.deepcopy(self.actual)
        actual['warnings']={}
        actual['lockfile']['dependency-count']=391
        reports={}
        for name,raw in [('actual',actual),('currentRegistry',current),('historical',copy.deepcopy(self.original))]:
            raw['database']=copy.deepcopy(self.original['database'])
            reports[name]=dict(dependencyCount=raw['lockfile']['dependency-count'],raw=raw,
                               returncode=1 if raw['warnings'].get('unsound',[]) else 0,
                               timeout=False,signal=None,stderr='',dbCommit='d'*40,validatedBytes=True)
        reports['actual']['lockSHA256']=m.closure.REVIEWED_LOCK_SHA
        reports['historical']['lockSHA256']=m.source.LOCK_SHA
        reports['currentRegistry']['lockSHA256']=m.closure.CONTROL_REGISTRY_SHA
        identity=dict(candidateSHA='c'*40,lockSHA256=m.closure.REVIEWED_LOCK_SHA,sourceSHA256='s'*64)
        source=dict(schemaVersion=1,verified=True,linuxModesVerified=True,patchedTreeSHA256=m.source.PATCHED_SHA)
        closure=dict(identity,verified=True,target=m.closure.TARGET,patchedTreeSHA256=m.source.PATCHED_SHA)
        closure['glib']=dict(source=m.REGISTRY,version=m.closure.FAMILY['glib'],checksum=m.closure.GLIB_CHECKSUM)
        regression=dict(identity,verified=True,sourceAndLockUnchanged=True,sourceSHA256='s'*64)
        audit=dict(identity,schemaVersion=2,verified=True,scannerVersion='cargo-audit-audit 0.22.2',dbCommit='d'*40,dbFresh=True,
                   dbFetchedAt=m.datetime.datetime.now(m.datetime.timezone.utc).isoformat(),originalLockSHA256=m.source.LOCK_SHA,originalLockBlob=m.source.LOCK_BLOB,currentRegistryGraphEquivalent=True,
                   reports=reports,currentRegistryLockSHA256=m.closure.CONTROL_REGISTRY_SHA,currentRegistrySeedSHA256=m.closure.CONTROL_REGISTRY_SHA)
        audit['registryControlScope']=m.closure.control_scope()
        regression['registryControlScope']=m.closure.control_scope()
        audit['dbSnapshot']=dict(format='git-shallow-bundle-v1',tree='a'*40,bundle=dict(path='advisory-db.bundle',size=123,sha256='b'*64),shallow=dict(path='advisory-db.shallow',size=41,sha256=m.source.sha(b'd'*40+b'\n')))
        regression.update(nativeBuild=dict(returncode=0,timeout=False),compiler='release: 1.101.0\n',profile=copy.deepcopy(m.controls.PROFILE),expectedSourceSHA256='s'*64,targetDirectories=['/one','/two','/three'],transitiveIdentities={'baseline':['x'],'patched':['x'],'preUpgrade':['x'],'application':['new']})
        for group,outcome in [('baseline','reproduced-null-pointer-ub'),('patched','passed'),('application','passed')]:
            regression[group]=[dict(method=method,outcome=outcome,executableSHA256='a'*64) for method in m.controls.METHODS]
        digest=m.source.sha(m.source.canonical(source))
        for item in (closure,regression,audit):item['sourceSHA256']=digest
        regression['expectedSourceSHA256']=digest
        return source,closure,regression,audit

    def blocked(self,values):self.assertEqual(m.evaluate_native(*values)['admission'],'blocked')

    def test_eligible_rule_separates_upstream_from_affected_controls(self):
        result=m.evaluate_native(*self.fixture())
        self.assertEqual(result['admission'],'pass');self.assertFalse(result['upstreamVersionAffected'])
        self.assertEqual(result['sourceRemediation'],'verified')
        self.assertEqual(result['reports']['actual']['raw']['warnings'],{})
        control=result['reports']['currentRegistry']['raw']['warnings']
        self.assertEqual({w['package']['name'] for w in control['unmaintained']},{'chrono','proc-macro-error'})
        self.assertEqual(control['unsound'][0]['advisory']['id'],'RUSTSEC-2024-0429')
        raw=result['reports']['historical']['raw']
        self.assertEqual(len(raw['warnings']['unsound']),2)
        self.assertEqual(len(raw['warnings']['yanked']),5)
        self.assertEqual(raw['vulnerabilities']['count'],5)

    def test_field_offset_withdrawal_is_fatal_for_the_application(self):
        raw=m.parse_raw((HERE/'fixtures/observed-0.22.2-application-20261228.stdout').read_bytes())
        self.assertFalse(raw['vulnerabilities']['found'])
        self.assertEqual(list(raw['warnings']),['yanked'])
        v=self.fixture()
        v[3]['reports']['actual']['raw']=raw
        self.blocked(v)

    def test_exact_withdrawal_is_required_in_each_frozen_control(self):
        # Compare against the previous complete records. Neither an older
        # snapshot nor another yanked crate is a substitute for this observation.
        actual=m.parse_raw((HERE/'fixtures/observed-0.22.2-application-20261228.stdout').read_bytes())
        withdrawn,=actual['warnings']['yanked']
        self.assertEqual(withdrawn['package']['name'],'field-offset')
        self.assertEqual(withdrawn['package']['version'],'0.3.6')
        for role,suffix in [('currentRegistry','registry'),('historical','historical')]:
            previous=m.parse_raw((HERE/f'fixtures/observed-0.22.2-{suffix}-20261226.stdout').read_bytes())
            new=self.fixture()[3]['reports'][role]['raw']
            self.assertEqual(new['warnings']['yanked'].count(withdrawn),1)
            new['warnings']['yanked'].remove(withdrawn)
            if not new['warnings']['yanked']:del new['warnings']['yanked']
            for field in ('warnings','vulnerabilities','settings','lockfile'):
                self.assertEqual(new[field],previous[field])
            for change in ('omit','repeat','rename','dependency','checksum','stale'):
                with self.subTest(role=role,change=change):
                    v=self.fixture()
                    raw=v[3]['reports'][role]['raw']
                    entries=raw['warnings']['yanked']
                    match=entries[entries.index(withdrawn)]
                    if change=='omit':entries.remove(match)
                    elif change=='repeat':entries.append(copy.deepcopy(match))
                    elif change=='rename':match['package']['name']='different'
                    elif change=='dependency':match['package']['dependencies'].pop()
                    elif change=='checksum':match['package']['checksum']='a'*64
                    else:raw['warnings']=copy.deepcopy(previous['warnings'])
                    self.blocked(v)

    def test_legacy_scope_is_required_for_the_v2_transport_name(self):
        for index in (2,3):
            v=self.fixture();del v[index]['registryControlScope'];self.blocked(v)
            v=self.fixture();v[index]['registryControlScope']['candidateSHA']='0'*40;self.blocked(v)

    def test_legacy_warning_is_fatal_on_the_current_graph(self):
        v=self.fixture();v[3]['reports']['actual']['raw']['warnings']=self.actual['warnings'];self.blocked(v)

    def test_unverified_upstream_identity_cannot_claim_unaffected(self):
        v=self.fixture();v[1]['glib']['checksum']='0'*64
        result=m.evaluate_native(*v)
        self.assertEqual(result['admission'],'blocked')
        self.assertIsNone(result['upstreamVersionAffected'])

    def test_control_cannot_substitute_for_the_application(self):
        for field,value in [('source',None),('version','0.18.5'),('checksum',m.source.ARCHIVE_SHA)]:
            v=self.fixture();v[1]['glib'][field]=value;self.blocked(v)

    def test_all_graphs_are_bound_to_their_exact_scan_inputs(self):
        for name in ('actual','currentRegistry','historical'):
            with self.subTest(graph=name):
                v=self.fixture();v[3]['reports'][name]['lockSHA256']='0'*64;self.blocked(v)

    def test_every_scanner_requires_a_normal_exit_and_integer_counts(self):
        for name in ('actual','currentRegistry','historical'):
            good=self.fixture()[3]['reports'][name]
            for field,value in (
                ('timeout',True),('timeout',0),('signal',9),('signal',0),
                ('returncode',bool(good['returncode'])),('returncode',float(good['returncode'])),
                ('returncode',None),('returncode',-9),('dependencyCount',float(good['dependencyCount'])),
            ):
                with self.subTest(graph=name,field=field,value=value):
                    v=self.fixture();v[3]['reports'][name][field]=value;self.blocked(v)
            for field in ('timeout','signal','returncode','dependencyCount'):
                with self.subTest(graph=name,missing=field):
                    v=self.fixture();del v[3]['reports'][name][field];self.blocked(v)

    def test_matching_forged_counts_cannot_replace_verified_lock_counts(self):
        with tempfile.TemporaryDirectory() as private:
            root=Path(private)/'candidate'
            subprocess.run([sys.executable,str(HERE.parents[1]/'tests/fixtures/native-security-replay.py'),str(root)],check=True,capture_output=True)
            evidence=root/'evidence'
            audit_path=evidence/'audit/audit.json'
            original=audit_path.read_bytes()
            for name in ('actual','currentRegistry','historical'):
                with self.subTest(graph=name):
                    audit=json.loads(original)
                    report=audit['reports'][name]
                    path=audit_path.parent/report['stdoutFile']
                    saved=path.read_bytes()
                    raw=json.loads(saved)
                    # Both counters and the retained stdout pin agree with each
                    # other. Only comparison with the verified lock detects this.
                    report['dependencyCount']=raw['lockfile']['dependency-count']=1
                    data=m.source.canonical(raw)
                    report['stdoutSHA256']=m.source.sha(data)
                    path.write_bytes(data)
                    audit_path.write_bytes(m.source.canonical(audit))
                    try:
                        with self.assertRaisesRegex(ValueError,name+' lock dependency count mismatch'):
                            m.verify_admission(root,evidence)
                    finally:
                        path.write_bytes(saved)
                        audit_path.write_bytes(original)
            self.assertEqual(m.verify_admission(root,evidence),json.loads((evidence/'admission.json').read_bytes()))

    def test_historical_findings_cannot_enter_other_graphs(self):
        for name in ('actual','currentRegistry'):
            for kind in ('yanked','unsound','vulnerabilities'):
                with self.subTest(graph=name,kind=kind):
                    v=self.fixture();report=v[3]['reports'][name];raw=report['raw']
                    if kind=='vulnerabilities':
                        raw[kind]=copy.deepcopy(self.original[kind]);report['returncode']=1
                    elif kind=='unsound':
                        raw['warnings'][kind]=copy.deepcopy(self.original['warnings'][kind]);report['returncode']=1
                    else:
                        raw['warnings'][kind]=copy.deepcopy(self.original['warnings'][kind])
                    self.blocked(v)

    def test_historical_records_cannot_be_omitted_or_rewritten(self):
        for change in ('omit','extra','versions','source','checksum','category','missing-vulnerability'):
            with self.subTest(change=change):
                v=self.fixture();raw=v[3]['reports']['historical']['raw']
                yanked=raw['warnings']['yanked'];errors=raw['vulnerabilities']
                if change=='omit':yanked.pop()
                elif change=='extra':yanked.append(copy.deepcopy(yanked[0]))
                elif change=='versions':errors['list'][0]['versions']['patched']=['>=0.0.1']
                elif change=='source':raw['warnings']['unsound'][-1]['package']['source']='foreign'
                elif change=='checksum':yanked[0]['package']['checksum']='a'*64
                elif change=='category':yanked[0]['kind']='notice'
                else:errors['list'].pop();errors['count']-=1
                self.blocked(v)

    def test_observed_tokio_actual_blocks(self):
        v=self.fixture();v[3]['reports']['actual']['raw']['warnings']['unsound']=[copy.deepcopy(self.historical['warnings']['unsound'][1])];v[3]['reports']['actual']['returncode']=1;self.blocked(v)
    def test_missing_current_reference(self):
        v=self.fixture();del v[3]['reports']['currentRegistry'];self.blocked(v)
    def test_mismatched_current_graph(self):
        v=self.fixture();v[3]['currentRegistryGraphEquivalent']=False;self.blocked(v)
    def test_missing_registry_glib(self):
        v=self.fixture();v[3]['reports']['currentRegistry']['raw']['warnings']['unsound']=[];self.blocked(v)
    def test_changed_affected_range(self):
        v=self.fixture();v[3]['reports']['currentRegistry']['raw']['warnings']['unsound'][0]['versions']['patched']=['>=0.18.5'];self.blocked(v)
    def test_changed_category(self):
        v=self.fixture();v[3]['reports']['currentRegistry']['raw']['warnings']['unsound'][0]['advisory']['informational']='notice';self.blocked(v)
    def test_changed_package(self):
        v=self.fixture();v[3]['reports']['currentRegistry']['raw']['warnings']['unsound'][0]['package']['version']='0.18.6';self.blocked(v)
    def test_db_mismatch(self):
        v=self.fixture();v[3]['reports']['actual']['dbCommit']='e'*40;self.blocked(v)
    def test_wrong_original_blob(self):
        v=self.fixture();v[3]['originalLockBlob']='0'*40;self.blocked(v)
    def test_stale_candidate(self):
        v=self.fixture();v[2]['candidateSHA']='0'*40;self.blocked(v)
    def test_stale_lock(self):
        v=self.fixture();v[2]['lockSHA256']='0'*64;self.blocked(v)
    def test_malformed_json(self):
        for raw in (b'{',b'{}',b'{"warnings":{},"warnings":{}}'):
            with self.assertRaises(ValueError):m.parse_raw(raw)
    def test_impossible_count(self):
        v=self.fixture();v[3]['reports']['actual']['raw']['vulnerabilities']['count']=1;self.blocked(v)
    def test_inconsistent_status(self):
        v=self.fixture();v[3]['reports']['actual']['returncode']=1;self.blocked(v)
    def test_infrastructure_failure(self):
        v=self.fixture();v[3]['reports']['actual']['stderr']='error: registry unavailable';self.blocked(v)
    def test_unknown_category(self):
        v=self.fixture();v[3]['reports']['actual']['raw']['warnings']['unknown']=[];self.blocked(v)
    def test_additional_vulnerability(self):
        v=self.fixture();r=v[3]['reports']['actual']['raw']['vulnerabilities'];r.update(found=True,count=1,list=[{'advisory':{'id':'RUSTSEC-2099-0001'}}]);self.blocked(v)
    def test_additional_unsound(self):
        v=self.fixture();v[3]['reports']['currentRegistry']['raw']['warnings']['unsound'].append(copy.deepcopy(self.historical['warnings']['unsound'][1]));self.blocked(v)
    def test_changed_tree(self):
        v=self.fixture();v[0]['patchedTreeSHA256']='0'*64;self.blocked(v)
    def test_incomplete_probes(self):
        v=self.fixture();v[2]['verified']=False;self.blocked(v)
    def test_verified_flag_does_not_replace_method_coverage(self):
        v=self.fixture();v[2]['baseline'].pop();self.blocked(v)
    def test_changed_transitive_identity_blocks_even_verified_flag(self):
        v=self.fixture();v[2]['transitiveIdentities']['baseline']=['foreign'];self.blocked(v)
    def test_unvalidated_raw_bytes(self):
        v=self.fixture();v[3]['reports']['actual']['validatedBytes']=False;self.blocked(v)
    def test_unknown_report_shape(self):
        v=self.fixture();v[3]['reports']['actual']['raw']['unknown']=True;self.blocked(v)
    def test_forged_source_binding(self):
        v=self.fixture();v[0]['fileCount']=120;self.blocked(v)
    def test_stale_db_timestamp(self):
        v=self.fixture();v[3]['dbFetchedAt']='2020-01-01T00:00:00+00:00';self.blocked(v)
    def test_lock_dependency_count_mismatch(self):
        v=self.fixture();v[3]['reports']['actual']['raw']['lockfile']['dependency-count']=430;self.blocked(v)
    def test_unknown_advisory_field(self):
        v=self.fixture();v[3]['reports']['currentRegistry']['raw']['warnings']['unsound'][0]['advisory']['unknown']=True;self.blocked(v)
    def test_stale_db(self):
        v=self.fixture();v[3]['dbFresh']=False;self.blocked(v)


    def test_new_policy_rejects_clean_v1_and_stripped_v2_before_restore(self):
        for version in (1,3,True,2.0,'2'):
            v=self.fixture();v[3]['schemaVersion']=version
            self.blocked(v)
            del v[3]['dbSnapshot'];self.blocked(v)
        v=self.fixture();del v[3]['dbSnapshot'];self.blocked(v)

    def test_future_db_timestamp(self):
        v=self.fixture();v[3]['dbFetchedAt']=(m.datetime.datetime.now(m.datetime.timezone.utc)+m.datetime.timedelta(hours=1)).isoformat();self.blocked(v)

    def test_duplicate_audit_keys_and_expiry_during_complete_verification(self):
        with tempfile.TemporaryDirectory() as private:
            root=Path(private)/'candidate'
            subprocess.run([sys.executable,str(HERE.parents[1]/'tests/fixtures/native-security-replay.py'),str(root)],check=True,capture_output=True)
            evidence=root/'evidence';path=evidence/'audit/audit.json';original=path.read_bytes()
            path.write_bytes(original.rstrip()[:-1]+b',"schemaVersion":2}')
            with self.assertRaisesRegex(ValueError,'duplicate JSON key'):m.verify_admission(root,evidence)
            path.write_bytes(original)
            audit=json.loads(original);fetched=m.datetime.datetime.fromisoformat(audit['dbFetchedAt'])
            clock=[fetched+m.datetime.timedelta(hours=5)]
            class Clock(m.datetime.datetime):
                @classmethod
                def now(cls,tz=None):return clock[0]
            real=m.auditor.advisory_git
            def advance(directory,*args,**kwargs):
                result=real(directory,*args,**kwargs)
                if args==('fsck','--full','--no-reflogs'):clock[0]=fetched+m.datetime.timedelta(hours=6,seconds=1)
                return result
            with patch.object(m.datetime,'datetime',Clock),patch.object(m.auditor,'advisory_git',side_effect=advance):
                result=m.verify_admission(root,evidence)
            self.assertEqual(result['admission'],'blocked');self.assertIn('stale/future advisory fetch timestamp',result['reasons'])
            self.assertEqual(path.read_bytes(),original)

if __name__=='__main__':unittest.main()
