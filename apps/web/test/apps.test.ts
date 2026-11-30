import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { appState, filterApps, lighthouseSentence, unifyApps } from '../src/lib/apps.ts'
import type { Alert, AppSummary, ContainerSummary, StackSummary } from '@capataz/shared'

const container=(name:string,stack:string|null,running=true):ContainerSummary=>({name,id:name,stack,state:running?'running':'exited',health:'none',image:'test:1',status:'',ports:[],protected:false,createdAt:0})
test('unified list keeps adopted compose projects and loose containers without duplicates',()=>{
  const items=unifyApps({containers:[container('a','media'),container('b','media'),container('loose',null,false)]})
  assert.equal(items.length,2)
  assert.equal(items[0]!.origin,'adotado')
  assert.equal(items[0]!.total,2)
  assert.equal(items[1]!.origin,'avulso')
  assert.equal(items[1]!.state,'neutral')
  assert.equal(filterApps(items,'media','todos').length,1)
  assert.equal(filterApps(items,'','parados').length,1)
})
test('state precedence gives failure and unhealthy containers priority over busy deploys',()=>{
  const a:AppSummary={name:'media',sourceType:'image',sourceLabel:'test:1',urls:[],running:1,total:1,lastDeployment:null}
  const base={name:'media',app:a,running:1,total:1,containers:[container('a','media')]}
  assert.equal(appState(base,[]).state,'ok')
  assert.equal(appState({...base,containers:[{...base.containers[0]!,health:'unhealthy'}]},[]).state,'warn')
  assert.equal(appState({...base,running:0},[]).state,'neutral')
})
test('lighthouse titles and plurals reflect attention and informational updates do not count',()=>{
  assert.deepEqual(lighthouseSentence(0,0,2,3),{title:'Tudo em ordem',subtitle:'2 de 3 apps no ar'})
  assert.match(lighthouseSentence(0,1,2,3).subtitle,/1 coisa precisa/)
  assert.equal(lighthouseSentence(1,0,2,3).title,'Precisa de atenção')
  assert.equal(lighthouseSentence(0,1,2,3).title,'Quase tudo em ordem')
  assert.equal(lighthouseSentence(0,0,0,0).subtitle,'Nenhum app ainda')
})
test('imported stack name can differ from its Docker project',()=>{
  const stack:StackSummary={name:'media',project:'media-original',dir:'/test',composeFile:'/test/compose.yaml',projectDirectory:'/test',services:['app'],running:1,total:1,lastCommit:null,issues:[]}
  const items=unifyApps({stacks:[stack],containers:[container('media-app','media-original')]})
  assert.equal(items.length,1)
  assert.equal(items[0]!.containers[0]!.name,'media-app')
})
test('a running unhealthy container with a critical alert is not described as stopped',()=>{
  const c={...container('oficina-app-1','oficina'),health:'unhealthy' as const}
  const alert:Alert={key:'critical',hostId:'local',target:c.name,rule:'container_unhealthy',severity:'critical',status:'firing',message:'Falha de saúde',firstSeen:1,lastSeen:1,resolvedAt:null}
  assert.deepEqual(appState({name:'oficina',containers:[c],running:1,total:1},[alert]),{state:'err',label:'com falha'})
})
test('a stopped app with a critical alert is described as stopped with error, not as running with failure',()=>{
  const c=container('oficina-app-1','oficina',false)
  const alert:Alert={key:'critical',hostId:'local',target:c.name,rule:'container_down',severity:'critical',status:'firing',message:'Parado',firstSeen:1,lastSeen:1,resolvedAt:null}
  assert.deepEqual(appState({name:'oficina',containers:[c],running:0,total:1},[alert]),{state:'err',label:'parado com erro'})
  assert.deepEqual(appState({name:'oficina',containers:[{...c,state:'running'}],running:1,total:1},[alert]),{state:'err',label:'com falha'})
  assert.equal(appState({name:'oficina',containers:[c],running:0,total:1},[{...alert,severity:'warning'}]).label,'atenção')
})
