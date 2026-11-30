import { expect, test, type Page } from '@playwright/test'

async function stateFixtures(page:Page) {
  const deployment=(name:string)=>({id:`fixture-${name}`,app:name,status:'healthy',reason:'create',sourceRef:null,imageTag:null,requestedBy:'teste',startedAt:1,finishedAt:2,error:null})
  const apps=['notas','oficina'].map(name=>({name,sourceType:'image',sourceLabel:'exemplo:1',urls:[],running:name==='notas'?0:1,total:1,lastDeployment:deployment(name)}))
  await page.route('**/api/ops/apps.list',r=>r.fulfill({json:apps}))
  await page.route('**/api/ops/stacks.list',r=>r.fulfill({json:[]}))
  await page.route('**/api/ops/containers.list',r=>r.fulfill({json:apps.map(a=>({id:`${a.name}-app-1`,name:`${a.name}-app-1`,stack:a.name,state:a.running?'running':'exited',health:a.running?'unhealthy':'none',image:'exemplo:1',status:'',ports:[],protected:false,createdAt:0}))}))
  await page.route('**/api/ops/alerts.list',async r=>{const res=await r.fetch();const body=await res.json();await r.fulfill({json:{...body,alerts:[{key:'fixture-critical',hostId:'local',target:'oficina-app-1',rule:'container_unhealthy',severity:'critical',status:'firing',message:'Falha de saúde',firstSeen:1,lastSeen:1,resolvedAt:null}]}})})
  await page.route('**/api/ops/app.read',r=>{const app=apps.find(a=>a.name===r.request().postDataJSON().name)!;return r.fulfill({json:{...app,spec:{name:app.name,source:{type:'image',image:'exemplo:1'},env:[],ports:[],volumes:[]},deployments:[deployment(app.name)]}})})
}

test('review A: cards, panel, detail and lighthouse use current state, not deployment history',async({page})=>{
  await stateFixtures(page)
  await page.goto('/apps')
  const oficina=page.getByRole('link',{name:/^oficina,/})
  await expect(oficina).toContainText('com falha')
  await expect(oficina).not.toContainText('parado com erro')
  await oficina.click()
  await expect(page.getByRole('dialog',{name:'oficina',exact:true}).getByLabel('Estado atual: com falha')).toBeVisible()
  await page.goto('/apps/oficina')
  await expect(page.getByLabel('Estado atual: com falha')).toBeVisible()
  await page.goto('/apps/notas')
  await expect(page.getByLabel('Estado atual: parado')).toBeVisible()
  await expect(page.locator('main .app-state')).toHaveCount(1)
  await page.goto('/')
  await expect(page.locator('.lighthouse-copy')).toContainText('Precisa de atenção')
  await expect(page.locator('.lighthouse-copy')).toContainText('0 de 2 apps no ar')
})

test('review A: errors and pending sources never expose empty or partial app counts',async({page})=>{
  await page.route('**/api/ops/apps.list',r=>r.fulfill({status:500,json:{code:'internal',error:'Falha simulada dos apps'}}))
  for(const path of ['/apps','/']){
    await page.goto(path)
    await expect(page.getByRole('alert').filter({hasText:'Falha simulada dos apps'})).toBeVisible()
    await expect(page.locator('main')).not.toContainText(/\d+ apps? · \d+ no ar/)
    if(path==='/')await expect(page.locator('.lighthouse-copy')).not.toContainText(/\d+ de \d+ apps no ar/)
  }
  await page.unroute('**/api/ops/apps.list')
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/ops/apps.list',async r=>{await gate;await r.fulfill({json:[]})})
  try{
    await page.goto('/apps')
    await expect(page.getByRole('status').filter({hasText:'Carregando…'}).first()).toBeVisible()
    await expect(page.locator('main')).not.toContainText(/\d+ apps? · \d+ no ar/)
  }finally{release()}
})

test('review B: danger starts on Cancel and Tab never escapes to BODY',async({page})=>{
  await page.goto('/apps?sel=jellyfin')
  await page.getByRole('listitem').filter({has:page.getByRole('link',{name:'jellyfin',exact:true})}).getByRole('button',{name:'Parar',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Parar container',exact:true})
  await expect(dialog.getByRole('button',{name:'Cancelar',exact:true})).toBeFocused()
  await expect(dialog.locator('.danger-tile')).toHaveText('!')
  for(const key of ['Tab','Tab','Tab','Tab','Shift+Tab','Shift+Tab','Shift+Tab']){
    await page.keyboard.press(key)
    expect(await dialog.evaluate(el=>el.contains(document.activeElement)&&document.activeElement!==document.body)).toBe(true)
  }
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click()
})

test('review B: current selection, titles, unavailable address and error heading remain explicit',async({page})=>{
  await stateFixtures(page)
  await page.goto('/apps?sel=notas')
  await expect(page).toHaveTitle('Apps · Zelador')
  await expect(page.getByRole('button',{name:'Abrir app',exact:true})).toHaveAccessibleDescription('Nenhum endereço publicado para este app.')
  await page.goto('/apps/notas')
  expect(await page.getByRole('link',{name:'Compose e histórico →'}).evaluate(el=>!!el.closest('.card'))).toBe(true)
  await page.goto('/containers/nao-existe')
  await expect(page.getByRole('heading',{name:'Container não encontrado',level:1})).toBeVisible()
  await page.goto('/apps')
  await page.emulateMedia({forcedColors:'active'})
  expect(await page.locator('.nav-island [aria-current=page]').evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('solid')
  expect(await page.getByRole('radio',{name:'Todos',exact:true}).evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('solid')
})

test('review C: filters fit 320px and sections reflow at a 195px CSS viewport',async({page})=>{
  for(const width of [320,195])for(const path of ['/apps','/servidor','/ajustes']){
    await page.setViewportSize({width,height:844})
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
    if(overflow>0)console.log(path,width,await page.locator('main *').evaluateAll(els=>els.map(el=>({tag:el.tagName,cls:el.className,right:el.getBoundingClientRect().right,width:el.getBoundingClientRect().width})).filter(e=>e.right>innerWidth).slice(0,8)))
    expect(overflow,`${path} ${width}`).toBeLessThanOrEqual(0)
    if(path==='/apps'){
      const group=page.getByRole('radiogroup',{name:'Filtrar apps'})
      expect(await group.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
    }
  }
})

test('review D: empty search shows Recentes and sections; typing exposes groups and cached stack containers',async({page})=>{
  await stateFixtures(page)
  await page.goto('/apps')
  await expect(page.getByRole('link',{name:/^oficina,/})).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(page.locator('.command-group')).toHaveText(['Ir para'])
  expect(await page.getByRole('option').count()).toBeLessThanOrEqual(8)
  const input=page.getByRole('combobox',{name:'Buscar comandos'})
  await input.fill('o')
  for(const group of ['Ir para','Apps e containers','Ações','Servidores'])await expect(page.locator('.command-group').filter({hasText:group})).toBeVisible()
  await input.fill('oficina-app-1')
  await expect(page.getByRole('option',{name:/oficina-app-1/})).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/containers\/oficina-app-1/)
  await page.keyboard.press('Control+k')
  await expect(page.locator('.command-group').first()).toHaveText('Recentes')
  await expect(page.locator('.command-group')).toHaveText(['Recentes','Ir para'])
})

test('review H: an app and its same-named container are told apart in the palette',async({page})=>{
  const container=(name:string,stack:string|null)=>({id:name,name,stack,state:'running',health:'none',image:'exemplo:1',status:'',ports:[],protected:false,createdAt:0})
  await page.route('**/api/ops/apps.list',r=>r.fulfill({json:[{name:'jellyfin',sourceType:'image',sourceLabel:'exemplo:1',urls:[],running:1,total:1,lastDeployment:null}]}))
  await page.route('**/api/ops/stacks.list',r=>r.fulfill({json:[]}))
  await page.route('**/api/ops/containers.list',r=>r.fulfill({json:[container('jellyfin','jellyfin'),container('solto',null)]}))
  await page.goto('/apps')
  await expect(page.getByRole('link',{name:/^jellyfin,/})).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox',{name:'Buscar comandos'}).fill('jellyfin')
  const options=page.getByRole('option')
  await expect(options).toHaveCount(2)
  const names=await options.allInnerTexts()
  expect(new Set(names.map(n=>n.replace('↵','').trim())).size).toBe(2)
  await expect(options.filter({hasText:'app'}).first()).toContainText('jellyfin · app')
  await expect(options.filter({hasText:'container de jellyfin'})).toHaveCount(1)
})

test('review E: a single fake sample is current data, not a zero-minute history',async({page})=>{
  await page.goto('/servidor?tab=metricas')
  await expect(page.getByText('Amostra atual',{exact:true})).toBeVisible()
  await expect(page.getByText('Aguardando mais amostras para traçar o gráfico.')).toHaveCount(3)
  await expect(page.getByText('Período',{exact:true})).toBeVisible()
  await expect(page.locator('main')).not.toContainText('últimos 0 min')
  await expect(page.locator('main')).not.toContainText('coletando…')
})

test('review G: tab titles follow the sub-page and an unknown route highlights nothing',async({page})=>{
  await page.goto('/servidor?tab=docker')
  await expect(page).toHaveTitle('Docker · Servidor · Zelador')
  await page.getByRole('tab',{name:'Espaço'}).click()
  await expect(page).toHaveTitle('Espaço · Servidor · Zelador')
  await page.goto('/apps/new')
  await expect(page).toHaveTitle('Novo app · Apps · Zelador')
  await page.goto('/containers/nao-existe')
  await expect(page).toHaveTitle('nao-existe · Apps · Zelador')
  await page.goto('/inexistente')
  await expect(page).toHaveTitle('Página não encontrada · Zelador')
  await expect(page.getByRole('heading',{name:'Página não encontrada',level:1})).toBeVisible()
  await expect(page.locator('.nav-island [aria-current]')).toHaveCount(0)
  expect(await page.locator('.nav-island .nav-highlight').evaluate(el=>getComputedStyle(el).display)).toBe('none')
})

test('review I: the manual Tab loop wraps first↔last inside a danger dialog (native modal alone leaks to BODY)',async({page})=>{
  await page.goto('/apps?sel=jellyfin')
  await page.getByRole('listitem').filter({has:page.getByRole('link',{name:'jellyfin',exact:true})}).getByRole('button',{name:'Parar',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Parar container',exact:true})
  const close=dialog.getByRole('button',{name:'Fechar diálogo'})
  const confirm=dialog.getByRole('button',{name:'Parar',exact:true})
  await expect(dialog.getByRole('button',{name:'Cancelar',exact:true})).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(confirm).toBeFocused()
})

test('review J: /apps opens with stacks.read or containers.read alone and refuses neither',async({page})=>{
  const asPermissions=async(permissions:string[])=>{
    await page.unroute('**/api/auth/me')
    await page.route('**/api/auth/me',async r=>{const res=await r.fetch();const me=await res.json();await r.fulfill({json:{...me,permissions}})})
  }
  const allowed=page.getByRole('heading',{name:'Apps',level:1})
  const refused=page.getByText('Você não tem permissão para ver esta página.')
  await asPermissions(['containers.read'])
  await page.goto('/apps')
  await expect(allowed).toBeVisible()
  await expect(refused).toHaveCount(0)
  await asPermissions(['stacks.read'])
  await page.goto('/apps')
  await expect(allowed).toBeVisible()
  await expect(refused).toHaveCount(0)
  await asPermissions(['metrics.read'])
  await page.goto('/apps')
  await expect(refused).toBeVisible()
  await expect(allowed).toHaveCount(0)
})
