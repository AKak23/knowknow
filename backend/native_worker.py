"""Child process for the production evidence-first engine. Stage the graph and job status atomically."""
import asyncio
import json
import sys
from pathlib import Path

from . import build_reviews, store
from .native_build import is_kimi_coding, is_mimo_flash, settings, write_state
from .native_projection import project


async def build(path, token, folder):
    from ontology_construct.config import AppConfig
    from ontology_construct.construction.builder import NativeBuilder
    from ontology_construct.llm.client import OpenAICompatibleChatClient
    from ontology_construct.models.chunk import Chunk

    config=settings()
    with store.connection(path) as db:
        request=json.loads(db.execute('SELECT request FROM model_jobs WHERE token=?',(token,)).fetchone()[0])
        docs=[store.document(db,k) for k in request['docs']]
        guidance=request.get('note','')
        if request.get('scope'):
            from .demo_support import broadband_business_template
            _,template=broadband_business_template(db)
            names=[n['name'] for n in template['instances'] if n['id'] in request['scope']]
            guidance='业务范围：'+'、'.join(names)+'。仅提取上传原文支持的事实。'+guidance
    chunks=[]
    for doc in docs:
        offset=0
        for seq,c in enumerate(doc['chunks']):
            text=''.join(c.get(k,'') for k in ('before','quote','text','after'))
            chunks.append(Chunk(id=c['id'],text=text,start_char=offset,end_char=offset+len(text),
                                token_count=len(text),heading_path=[c['section']],metadata=dict(doc_id=doc['id'],source_name=doc['name'],seq=seq,page=c['page'])))
            offset+=len(text)+1
    cfg=AppConfig()
    cfg.build_quality.require_all_chunks=True
    cfg.llm.backend='openai'
    cfg.llm.base_url=config['base_url'].strip()
    cfg.llm.model=config['model'].strip()
    # The Kimi coding gateway rejects the extractor's default sampling temperature.
    if is_kimi_coding(config):
        cfg.llm.temperature = 0.6
    if is_kimi_coding(config) or is_mimo_flash(config):
        cfg.llm.extra_body = {"thinking": {"type": "disabled"}}
        cfg.llm.max_tokens = 12000
    cfg.ontology_profiles['default'].ontology_name=request['name']
    stages={'windowing':'整理文档窗口','extract_windows':'按文档窗口抽取','extract':'按原文抽取','global_brief':'归纳文档','synthesize':'合并业务概念','materialize':'生成实例与关系',
            'repair':'核对证据','compile_rules':'整理规则','validation':'校验本体','saving':'保存构建结果'}
    def stage(name,**details):
        label = stages.get(name,name)
        progress = details.get('progress_detail') or {}
        if isinstance(progress.get('completed'),int) and isinstance(progress.get('total'),int):
            label += f"（{progress['completed']} / {progress['total']}{progress.get('unit','')}）"
        if details.get('notice') == 'model_wait':
            label = details.get('message') or label
        write_state(path,token,status='RUNNING',stage=label)
    import httpx
    class GatewayClient(OpenAICompatibleChatClient):
        unavailable=False

        async def complete(self,*args,**kwargs):
            try:
                return await super().complete(*args,**kwargs)
            except Exception as err:
                cause=err
                while cause:
                    if isinstance(cause,(httpx.TransportError,httpx.HTTPStatusError)):
                        self.unavailable=True
                        break
                    cause=cause.__cause__
                raise

    client=GatewayClient(cfg.llm,config.get('api_key','').strip())
    try:
        # Read the actual prompt set, excluding macOS resource forks on external drives.
        from ontology_construct.config import project_root
        prompts={p.stem:p.read_text() for p in (project_root()/'prompts/native').glob('*.txt') if not p.name.startswith('.')}
        result=await NativeBuilder(cfg,client=client,on_stage=stage).build(chunks,folder,namespace=token,prompts=prompts,
                                                                          defer_connectivity=True,supplemental_prompt=guidance)
    except Exception:
        if client.unavailable:
            write_state(path,token,status='FAILED',stage='模型网关访问失败',gatewayFailed=True,
                        error='模型网关请求失败，请核对网络、模型权限与额度。')
            return
        raise
    finally:
        await client.aclose()
    ontology = result.ontology.model_dump()
    # The upstream executable export strips descriptive rules. The workbench
    # also publishes these as cited knowledge, while keeping its action export.
    full = folder / 'ontology.full.json'
    if full.is_file():
        ontology['tags'] = json.loads(full.read_text(encoding='utf-8'))['tags']
    graph=project(ontology,result.instances.model_dump(),docs)
    if not graph['concepts']:
        raise ValueError('未抽取到有原文依据的本体，请核对材料内容和模型输出')
    from .ontology import ident
    info=dict(id=ident('o'),name=request['name'],owner='本地用户',desc=result.ontology.ontologyDesc,version=0,
              template='KnowKnow 自动构建',engine='evidence_first',model=cfg.llm.model)
    with store.connection(path,True) as db:
        current = json.loads(db.execute('SELECT state FROM model_jobs WHERE token=?',(token,)).fetchone()[0])
        if current['status'] != 'RUNNING':
            return
        state = build_reviews.stage_graph(db, 'native:'+token, info, graph, '模型从材料构建',
                                          [['+','来源',d['name']] for d in docs], 'model',
                                          origin=request.get('origin'))
        state['chunks'] = len(chunks)
        db.execute('UPDATE model_jobs SET state=? WHERE token=?',(store.dumps(state),token))


if __name__=='__main__':
    path,token,folder=Path(sys.argv[1]),sys.argv[2],Path(sys.argv[3])
    try:
        asyncio.run(build(path,token,folder))
    except Exception as exc:
        # Keep response bodies, credentials, prompts and source material out of the public error.
        text=str(exc).lower()
        message='模型或引擎未完成构建，请检查模型名称、网络或输入文档。'
        if '401' in text or '403' in text or 'auth' in text:
            message='模型网关拒绝认证，请检查密钥和模型权限。'
        elif 'quota' in text or '429' in text:
            message='模型网关额度或限流阻止了构建。'
        elif '实例关系端点与概念关系不一致' in text:
            message='构建引擎输出的实例关系类型与概念关系不一致，未发布此次结果。'
        elif '部分文档窗口抽取失败' in str(exc):
            message='部分文档窗口未能完成抽取，未发布本体。请检查模型输出上限，或分批构建。'
        elif '原文依据' in str(exc):
            message='模型没有返回可追溯到所选文档的本体。'
        write_state(path,token,status='FAILED',stage='构建失败',error=message)
