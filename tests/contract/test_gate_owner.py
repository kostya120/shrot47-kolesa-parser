import json
import subprocess
from copy import deepcopy
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, FormatChecker, ValidationError

SCHEMA_PATH = Path(__file__).resolve().parents[2] / 'contracts/v1/shrot47-contract-v1.schema.json'
SCHEMA = json.loads(SCHEMA_PATH.read_text(encoding='utf-8'))

def definition(name):
    return Draft202012Validator({'$schema': SCHEMA['$schema'], '$defs': SCHEMA['$defs'], '$ref': f'#/$defs/{name}'}, format_checker=FormatChecker())

def decision():
    return {'schema_version': '1.0.0', 'job_id': '11111111-1111-4111-8111-111111111111',
            'source':'kolesa_kz', 'source_listing_id':'12345',
            'snapshot_id':'22222222-2222-4222-8222-222222222222',
            'match_status':'VERIFIED_MATCH', 'relevance_score':100,
            'included_in_calculation':True, 'segment':'USED_ORIGINAL',
            'reasons':[{'code':'MATCH_VERIFIED','explanation':'Exact match'}],
            'decided_at':'2026-11-22T08:00:00+05:00', 'rules_version':'1', 'model_version':None}

def test_schema_draft_and_root():
    Draft202012Validator.check_schema(SCHEMA)
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA,format_checker=FormatChecker()).validate({})

def test_reject_price_missing_when_included():
    d=decision();definition('ListingDecision').validate(d)
    bad=deepcopy(d);bad['reasons'].append({'code':'PRICE_MISSING','explanation':'No price'})
    with pytest.raises(ValidationError):definition('ListingDecision').validate(bad)

def test_reject_synthetic_reason_when_included():
    bad=decision();bad['reasons']=[{'code':'SYNTHETIC_DATA','explanation':'Fixture'}]
    with pytest.raises(ValidationError):definition('ListingDecision').validate(bad)

def test_requires_exclusion_reason_when_not_included():
    bad=decision();bad['included_in_calculation']=False
    with pytest.raises(ValidationError):definition('ListingDecision').validate(bad)

def test_mode_source_isolated():
    x={'schema_version':'1.0.0','query':'Audi A4 B5 generator','idempotency_key':'example123','mode':'LIVE','sources':['kolesa_kz']}
    definition('SearchRequest').validate(x)
    x['sources']=['fixture']
    with pytest.raises(ValidationError):definition('SearchRequest').validate(x)

def test_actual_worker_health_and_readiness_match_schema():
    probe = Path(__file__).with_name('worker_contract_probe.mjs')
    completed = subprocess.run(['node', str(probe)], check=True, capture_output=True, text=True)
    output = json.loads(completed.stdout)
    definition('Health').validate(output['health'])
    definition('Ready').validate(output['ready'])
    definition('SearchAccepted').validate(output['accepted'])
    definition('Job').validate(output['job'])
    definition('SearchResult').validate(output['result'])
    definition('ErrorInfo').validate(output['error'])
