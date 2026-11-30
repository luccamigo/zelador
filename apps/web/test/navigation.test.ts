import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { legacyDestination, pageTitle, panelRoute, sectionFor } from '../src/lib/navigation.ts'
import { searchRank } from '../src/lib/search.ts'

const all=()=>true
test('legacy redirects preserve unrelated parameters and translate Docker subtabs',()=>{
  assert.equal(legacyDestination('/system','?tab=networks&host=lab'),'/servidor?tab=docker&host=lab&sub=redes')
  assert.equal(legacyDestination('/stacks','?q=media'),'/apps?q=media')
  assert.equal(legacyDestination('/confirmations/abc','?x=1'),null)
  assert.equal(sectionFor('/containers/a'),'/apps')
})
test('panel availability is scoped to the activity tab, not the selected host',()=>{
  assert.equal(panelRoute('/atividade','?tab=auditoria',false),true)
  assert.equal(panelRoute('/atividade','?tab=alertas',true),false)
  assert.equal(panelRoute('/atividade','',true),true)
  assert.equal(panelRoute('/atividade','',false),false)
  assert.equal(panelRoute('/confirmations/abc','',false),true)
})
test('command matching ignores accents and orders exact, prefix, subsequence',()=>{
  assert.equal(searchRank('Aparência','aparencia'),0)
  assert.equal(searchRank('Servidor › Espaço','servidor'),1)
  assert.equal(searchRank('Servidor › Espaço','svsp'),2)
  assert.equal(searchRank('Servidor','zz'),-1)
})
test('unknown routes belong to no section and get their own title',()=>{
  assert.equal(sectionFor('/inexistente'),null)
  assert.equal(sectionFor('/appsxyz'),null)
  assert.equal(sectionFor('/'),'/')
  assert.equal(sectionFor('/apps/new'),'/apps')
  assert.equal(sectionFor('/servidor'),'/servidor')
  assert.equal(pageTitle('/inexistente','',all,all),'Página não encontrada · Zelador')
})
test('page titles name the sub-page: server tabs, new app, app, container',()=>{
  assert.equal(pageTitle('/','',all,all),'Início · Zelador')
  assert.equal(pageTitle('/servidor','?tab=docker',all,all),'Docker · Servidor · Zelador')
  assert.equal(pageTitle('/servidor','',all,all),'Métricas · Servidor · Zelador')
  assert.equal(pageTitle('/servidor','',(p)=>p==='system.read',all),'Espaço · Servidor · Zelador')
  assert.equal(pageTitle('/servidor','?tab=nada',all,all),'Servidor · Zelador')
  assert.equal(pageTitle('/atividade','?tab=alertas',all,all),'Alertas · Atividade · Zelador')
  assert.equal(pageTitle('/ajustes','?tab=conta',all,all),'Conta · Ajustes · Zelador')
  assert.equal(pageTitle('/apps','',all,all),'Apps · Zelador')
  assert.equal(pageTitle('/apps/new','',all,all),'Novo app · Apps · Zelador')
  assert.equal(pageTitle('/apps/notas','',all,all),'notas · Apps · Zelador')
  assert.equal(pageTitle('/stacks/media%20box','',all,all),'media box · Apps · Zelador')
  assert.equal(pageTitle('/containers/oficina-app-1','',all,all),'oficina-app-1 · Apps · Zelador')
  assert.equal(pageTitle('/containers/%E0%A4%A','',all,all),'%E0%A4%A · Apps · Zelador')
  assert.equal(pageTitle('/confirmations/abc','',all,all),'Confirmações · Zelador')
  assert.equal(pageTitle('/login','',all,all),'Entrar · Zelador')
})
