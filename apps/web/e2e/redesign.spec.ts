import { test, expect } from '@playwright/test'

test('six sections, skip link, theme and keyboard tabs',async({page})=>{
  await page.goto('/')
  await expect(page).toHaveTitle('Início · Zelador')
  await expect(page.locator('html')).toHaveAttribute('data-tema','escuro')
  await expect(page.getByRole('navigation',{name:'Navegação principal'}).getByRole('link')).toHaveCount(6)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link',{name:'Pular para o conteúdo'})).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading',{level:1})).toBeFocused()
  await page.goto('/ajustes?tab=conta')
  await page.getByRole('radio',{name:'Claro',exact:true}).click()
  await expect(page.locator('html')).toHaveAttribute('data-tema','claro')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-tema','claro')
  await page.getByRole('tab',{name:'Conta',exact:true}).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab',{name:'Tokens',exact:true})).toBeFocused()
  await expect(page.getByRole('tabpanel')).toBeVisible()
  await expect(page.getByRole('heading',{level:1})).toHaveCount(1)
})

test('old links redirect, preserve query, and select the correct section',async({page})=>{
  const routes=[['/system?tab=networks&q=x','/servidor?tab=docker&q=x&sub=redes','Servidor'],['/stacks?q=jellyfin','/apps?q=jellyfin','Apps'],['/audit?before=9','/atividade?before=9&tab=auditoria','Atividade'],['/account?x=1','/ajustes?x=1&tab=conta','Ajustes']]
  for(const [before,after,label] of routes){
    await page.goto(before!)
    await expect(page).toHaveURL(new RegExp(after!.replace(/[?]/g,'\\?')))
    await expect(page.getByRole('navigation',{name:'Navegação principal'}).getByRole('link',{name:label,exact:true})).toHaveAttribute('aria-current','page')
  }
})

test('Apps panel keeps list mounted, returns focus, and Back closes it',async({page})=>{
  let calls=0
  page.on('request',r=>{if(r.url().includes('/api/ops/containers.list'))calls++})
  await page.goto('/apps')
  const card=page.getByRole('link',{name:/^jellyfin, adotado/})
  await expect(card).toBeVisible()
  const initial=calls
  await card.click()
  await expect(page.getByRole('dialog',{name:'jellyfin',exact:true})).toBeVisible()
  await expect(page.getByRole('heading',{name:'jellyfin',level:2})).toBeFocused()
  expect(calls).toBe(initial)
  await page.keyboard.press('Escape')
  await expect(card).toBeFocused()
  await card.click()
  await page.goBack()
  await expect(page.locator('.app-detail')).toHaveCount(0)
  await page.getByRole('searchbox',{name:'Buscar apps'}).fill('nada-encontrado')
  await expect(page.getByText('Nenhum app corresponde.')).toBeVisible()
  await page.getByRole('button',{name:'Limpar filtros'}).click()
  await expect(card).toBeVisible()
})

test('command palette uses cache, handles accents and keyboard without mutations',async({page})=>{
  await page.goto('/apps')
  await expect(page.getByRole('link',{name:/^jellyfin, adotado/})).toBeVisible()
  let reads=0,writes=0
  page.on('request',r=>{if(r.url().includes('/api/ops/')){if(r.url().includes('.list'))reads++;else if(r.method()==='POST')writes++}})
  await page.keyboard.press('Control+k')
  const input=page.getByRole('combobox',{name:'Buscar comandos'})
  await expect(input).toBeFocused()
  await input.fill('espaco')
  await expect(page.getByRole('option',{name:/Servidor › Espaço/})).toBeVisible()
  expect(reads).toBe(0)
  expect(writes).toBe(0)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/servidor\?tab=espaco/)
  await page.keyboard.press('Control+k')
  await input.fill('zzzzz')
  await expect(page.getByText(/Nada encontrado para/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.command-palette')).not.toBeVisible()
})

test('native confirmation traps focus and blocks command palette until closed',async({page})=>{
  await page.goto('/apps?sel=jellyfin')
  const row=page.getByRole('listitem').filter({has:page.getByRole('link',{name:'jellyfin',exact:true})})
  const trigger=row.getByRole('button',{name:'Reiniciar',exact:true})
  await trigger.click()
  const dialog=page.getByRole('dialog',{name:'Reiniciar container',exact:true})
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(page.locator('.command-palette')).not.toBeVisible()
  for(let i=0;i<8;i++)await page.keyboard.press('Tab')
  expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

test('mobile sheet is modal, expands by keyboard and closes by dragging the handle',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  await page.goto('/apps')
  await page.getByRole('link',{name:/^jellyfin, adotado/}).click()
  const panel=page.getByRole('dialog',{name:'jellyfin',exact:true})
  await expect(panel).toHaveAttribute('aria-modal','true')
  const handle=page.getByRole('button',{name:'Expandir painel'})
  await handle.click()
  await expect(page.getByRole('button',{name:'Recolher painel'})).toHaveAttribute('aria-expanded','true')
  await expect.poll(()=>panel.evaluate(el=>Math.round(new DOMMatrixReadOnly(getComputedStyle(el).transform).m42))).toBe(0)
  const box=await page.getByRole('button',{name:'Recolher painel'}).boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x+box!.width/2,box!.y+16)
  await page.mouse.down()
  await page.mouse.move(box!.x+box!.width/2,box!.y+150,{steps:6})
  await page.mouse.up()
  await expect(panel).not.toBeVisible()
  await expect(page.getByRole('link',{name:/^jellyfin, adotado/})).toBeFocused()
})

test('permissions follow real API roles and cannot be widened by section links',async({page,browser})=>{
  // These users live only in the disposable core database.
  for(const role of ['viewer','operator'] as const){
    const created=await page.request.post('/api/users',{headers:{'x-capataz-request':'1'},data:{username:`design-${role}`,password:'teste-zelador-12345',role}})
    expect(created.status()).toBe(201)
    const context=await browser.newContext({storageState:undefined})
    const p=await context.newPage()
    await p.goto('/login')
    await p.getByLabel('Usuário',{exact:true}).fill(`design-${role}`)
    await p.getByLabel('Senha',{exact:true}).fill('teste-zelador-12345')
    await p.getByRole('button',{name:'Entrar',exact:true}).click()
    await expect(p.getByRole('navigation',{name:'Navegação principal'})).toBeVisible()
    await p.goto('/ajustes')
    await expect(p.getByRole('tab',{name:'Usuários',exact:true})).toHaveCount(0)
    await p.goto('/ajustes?tab=usuarios')
    await expect(p.getByText('Você não tem permissão para ver esta página.')).toBeVisible()
    await p.goto('/apps')
    await expect(p.getByRole('link',{name:'+ Novo app',exact:true})).toHaveCount(role==='viewer'?0:1)
    await context.close()
  }
})

test('reduced motion, opaque materials, focus and high contrast remain usable',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce',contrast:'more',forcedColors:'active'})
  await page.goto('/apps')
  const card=page.getByRole('link',{name:/^jellyfin, adotado/})
  await expect(card).toBeVisible()
  await card.focus()
  expect(await card.evaluate(el=>getComputedStyle(el).outlineStyle)).not.toBe('none')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog',{name:'jellyfin',exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card).toBeFocused()
  await page.emulateMedia({forcedColors:'none',contrast:'more'})
  expect(await page.locator('.nav-island').evaluate(el=>getComputedStyle(el).backdropFilter)).toBe('none')
  const session=await page.context().newCDPSession(page)
  await session.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-transparency',value:'reduce'}]})
  expect(await page.evaluate(()=>matchMedia('(prefers-reduced-transparency:reduce)').matches)).toBe(true)
  expect(await page.locator('.nav-island').evaluate(el=>getComputedStyle(el).backdropFilter)).toBe('none')
})

test('radar keeps one real server, and over eight offers the server picker',async({page})=>{
  await page.route('**/api/hosts',async route=>{const res=await route.fetch();const hosts=await res.json();await route.fulfill({json:[hosts[0],...Array.from({length:8},(_,i)=>({...hosts[0],id:`fixture-${i}`,name:`teste-${i}`,local:false}))]})})
  await page.goto('/')
  await expect(page.locator('.radar-node')).toHaveCount(8)
  await page.getByRole('button',{name:'+1 servidores'}).click()
  await expect(page.getByRole('listbox',{name:'Servidores'})).toBeVisible()
  await expect(page.getByRole('option')).toHaveCount(9)
  await page.keyboard.press('Escape')
})

test('large text and mobile landscape preserve the main controls',async({page})=>{
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:900})
    await page.goto('/apps')
    await page.getByRole('heading',{name:'Apps',level:1}).waitFor()
    await page.addStyleTag({content:'html { font-size:200%; }'})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0)
    await expect(page.getByRole('searchbox',{name:'Buscar apps'})).toBeVisible()
  }
  await page.setViewportSize({width:740,height:360})
  await page.goto('/apps')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0)
})

test('forty app cards expose every state and scroll without card blur',async({page},info)=>{
  const data=Array.from({length:40},(_,i)=>({name:`fixture-app-${String(i).padStart(2,'0')}`,sourceType:'image',sourceLabel:'exemplo/teste:1.0',urls:[],running:i===0?0:1,total:i===1?2:1,lastDeployment:i===2||i===3?{id:`fixture-${i}`,app:`fixture-app-${String(i).padStart(2,'0')}`,status:i===2?'failed':'building',reason:'create',sourceRef:null,imageTag:null,requestedBy:'dados de teste',startedAt:Date.now(),finishedAt:null,error:null}:null}))
  await page.route('**/api/ops/apps.list',r=>r.fulfill({json:data}))
  await page.route('**/api/ops/stacks.list',r=>r.fulfill({json:[]}))
  await page.route('**/api/ops/containers.list',r=>r.fulfill({json:[]}))
  await page.goto('/apps')
  await expect(page.locator('.app-card')).toHaveCount(40)
  for(const state of ['neutral','warn','err','info','ok'])await expect(page.locator(`.app-card.app-${state}`).first()).toBeVisible()
  expect(await page.locator('.app-card').evaluateAll(els=>els.every(el=>getComputedStyle(el).backdropFilter==='none'))).toBe(true)
  const timing=await page.evaluate(async()=>{
    const times:number[]=[]
    let previous=0
    await new Promise<void>(resolve=>{let n=0;const frame=(time:number)=>{if(previous)times.push(time-previous);previous=time;scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*(.5+.5*Math.sin(n/15)));if(++n<120)requestAnimationFrame(frame);else resolve()};requestAnimationFrame(frame)})
    times.sort((a,b)=>a-b)
    return {median:times[Math.floor(times.length/2)],p95:times[Math.floor(times.length*.95)],fps:1000/(times.reduce((a,b)=>a+b,0)/times.length)}
  })
  await info.attach('scroll-timing',{body:JSON.stringify(timing,null,2),contentType:'application/json'})
  console.log('40 cards scroll timing:',JSON.stringify(timing))
  expect(timing.median).toBeLessThan(22)
})

for(const theme of ['escuro','claro'] as const)for(const width of [1440,820,390]){
  test(`captures ${theme} ${width}`,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:1000})
    await page.addInitScript(theme=>localStorage.setItem('zelador.tema',theme),theme)
    for(const [name,path] of [['inicio','/'],['apps','/apps'],['painel','/apps?sel=jellyfin'],['arquivos','/files'],['servidor','/servidor?tab=metricas'],['atividade','/atividade?tab=auditoria'],['ajustes','/ajustes?tab=conta']]){
      await page.goto(path!)
      await page.getByRole('heading',{level:1}).waitFor()
      await page.waitForLoadState('networkidle')
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
      expect(overflow,`${name} ${theme} ${width}`).toBeLessThanOrEqual(0)
      await page.screenshot({path:info.outputPath(`${name}-${theme}-${width}.png`),fullPage:true})
    }
  })
}
