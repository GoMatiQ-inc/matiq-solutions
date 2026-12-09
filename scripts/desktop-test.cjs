const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const { _electron: electron } = require("playwright");
const { create } = require("@matiq-solutions/sdk/cli.cjs"),
  { pack, hash, sign } = require("@matiq-solutions/sdk");
const {
  capture,
  captureTree,
  verifyStopped,
} = require("@matiq-solutions/sdk/fixture-lifecycle.cjs");
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "matiq-suite-desktop-")),
    source = path.join(root, "independent-tool-repository");
  let app,
    owned = [],
    restarted = [],
    expired = false;
  const watchdog = setTimeout(() => {
    expired = true;
    app?.process().kill("SIGTERM");
  }, 150000);
  try {
    const manifest = await create(source, {
      id: "com.matiq.fixture",
      name: "Local document",
    });
    async function stageShared(directory) {
      for(const name of ['runtime','shell']) await fs.cp(path.join(__dirname,'../packages',name),path.join(directory,'node_modules/@matiq-solutions',name),{recursive:true,filter:file=>!file.split(path.sep).includes('node_modules')});
    }
    await stageShared(source);
    const adapterFile = path.join(source, "src/tool.cjs");
    let adapter = await fs.readFile(adapterFile, "utf8");
    adapter = adapter.replace(
      "let savedText='',saving=false;",
      "let savedText='',saving=false,recording=false,chunks=0;",
    );
    adapter = adapter.replace(
      "if(name==='load')",
      "if(name==='fixture.record'){recording=true;return true;}if(name==='fixture.chunk'){if(!recording)throw Error('Fixture is not recording');return ++chunks;}if(name==='fixture.stop'){recording=false;return chunks;}if(name==='fixture.close')return host.close();if(name==='load')",
    );
    adapter = adapter.replace(
      "status:async()=>{const current=",
      "status:async()=>{if(globalThis.fixtureBrokenStatus)throw Error('Fixture renderer unavailable');if(recording)return {busy:true,reason:'recording fixture audio'};const current=",
    );
    adapter=adapter.replace("dispose:async()=>{await setup.idle();}","dispose:async()=>{if(globalThis.fixtureFailDispose){globalThis.fixtureFailDispose=false;throw Error('Fixture helper still stopping');}await setup.idle();}");
    await fs.writeFile(adapterFile, adapter);
    const htmlFile=path.join(source,'src/index.html');
    await fs.writeFile(htmlFile,(await fs.readFile(htmlFile,'utf8')).replace('<h2>Settings</h2><p>This tool has no additional settings.</p>','<h2>Fixture preferences</h2><label>Display label<input aria-label="Display label"></label>'));
    const keys = crypto.generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({ type: "spki", format: "pem" });
    const packages = {},
      entries = [];
    for (const version of ["0.1.0", "0.1.1", "0.1.2"]) {
      const file = path.join(root, version + ".mqt"),
        meta = await pack({
          root: source,
          manifest: { ...manifest, version },
          publisher: "fixture",
          privateKey: keys.privateKey,
          include: ["src", "node_modules"],
          output: file,
        });
      const url = "https://fixture.invalid/" + version;
      packages[url] = file;
      entries.push({
        ...manifest,
        version,
        packages: { [process.platform + "-" + process.arch]: { url, ...meta } },
      });
    }
    const secondSource=path.join(root,"second-independent-tool-repository"),secondManifest=await create(secondSource,{id:"com.matiq.fixture-second",name:"Other document"}),secondEntries=[];await stageShared(secondSource);
    for(const version of ["0.1.0","0.1.1"]){const file=path.join(root,"second-"+version+".mqt"),meta=await pack({root:secondSource,manifest:{...secondManifest,version},publisher:"fixture",privateKey:keys.privateKey,include:["src","node_modules"],output:file}),url="https://fixture.invalid/second-"+version;packages[url]=file;secondEntries.push({...secondManifest,version,packages:{[process.platform+"-"+process.arch]:{url,...meta}}});}
    const configFile = path.join(root, "fixture.json");
    const config = {
      profile: path.join(root, "profile"),
      publishers: { fixture: publicKey },
      catalog: { schema: 1, sequence: 1, tools: [entries[0]] },
      packages,
      downloadDelayMs:5000,
    };
    async function launch(entry = "desktop-entry.cjs") {
      await fs.writeFile(configFile, JSON.stringify(config));
      app = await electron.launch({
        executablePath:require("electron"),
        args: [path.join(__dirname, entry)],
        env: { ...process.env, MATIQ_FIXTURE_CONFIG: configFile },
        timeout: 30000,
      });
      owned = captureTree(capture(app.process()));
      app
        .context()
        .on("page", (p) => {
          p.on("pageerror", error => console.error("Fixture renderer error:", error.message));
          p.on("console", message => {if(message.type()==='error')console.error('Fixture browser error:',message.text());});
          },
        );
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      return page;
    }
    async function replaceCatalog(tools){
      const state=await page.evaluate(()=>window.solutions.request("state")),signed={schema:1,sequence:Math.max(state.catalog.sequence,state.settings.catalogSequence||0)+1,expires:new Date(Date.now()+86400000).toISOString(),tools},envelope={signed,publisher:"fixture",signature:sign(signed,keys.privateKey)};
      await app.evaluate((_,envelope)=>{globalThis.fetch=async()=>new Response(JSON.stringify(envelope),{status:200});},envelope);
      await page.evaluate(()=>window.solutions.request("catalog.refresh"));
    }
    async function finishSetup(workspace) {
      const wizard=workspace.getByRole('dialog');
      await wizard.waitFor({state:'visible'});
      for(const label of ['I reviewed local storage and sharing.','I reviewed this tool’s settings.']) {
        await workspace.getByRole('checkbox',{name:label,exact:true}).check();
        await workspace.getByRole('button',{name:'Continue',exact:true}).click();
      }
      await workspace.getByRole('button',{name:'Finish setup',exact:true}).click();
    }
    async function close() {
      if (!app) return;
      owned = captureTree(capture(app.process()));
      await app.close();
      app = null;
      for (const process of owned) await verifyStopped(process);
      owned = [];
    }
    async function waitOverlay(value){for(let i=0;i<100;i++){if(await app.evaluate(()=>globalThis.fixtureSuite.host.overlay)===value)return;await new Promise(r=>setTimeout(r,20));}assert.fail('Launcher must synchronize native view visibility.');}
    async function menuPage(name){await page.getByRole('button',{name:'Open app launcher',exact:true}).click();await page.getByRole('dialog',{name:'Installed apps'}).getByRole('button',{name,exact:true}).click();}
    async function overview(name){await menuPage('Marketplace');await page.getByRole('table',{name:'Available tools'}).getByRole('button',{name,exact:true}).click();}
    let page = await launch();
    await page
      .getByText(
        "No tools installed. Browse the marketplace to choose your first tool.",
        { exact: true },
      )
      .waitFor();
    assert.equal((await fs.readdir(config.profile)).includes("tools"), false);
    await page
      .getByRole("button", { name: "Browse marketplace", exact: true })
      .click();
    await page.getByRole("button", { name: "Local document", exact: true }).click();
    await page.getByRole("button", { name: "Install", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Install", exact: true })
      .click();
    await page.getByRole("button",{name:"Cancel download",exact:true}).click();
    await page.getByText("Download cancelled. Choose Install or Download update to try again.",{exact:true}).waitFor();
    assert.deepEqual((await page.evaluate(()=>window.solutions.request("state"))).installed.tools,{});
    config.downloadDelayMs=0;await app.evaluate(()=>{globalThis.fixtureConfig.downloadDelayMs=0;});
    await page.getByRole("button",{name:"Install",exact:true}).click();
    await page.getByRole("dialog").getByRole("button",{name:"Install",exact:true}).click();
    await page
      .getByText("Local document installed. Choose Open.", { exact: true })
      .waitFor();
    await app.evaluate(()=>{
      const shell=globalThis.fixtureShell;globalThis.fixtureOriginalApply=shell.apply;
      shell.apply=async()=>{throw Error("Fixture stylesheet unavailable");};
      globalThis.fixtureFailDispose=true;globalThis.fixtureBrokenStatus=true;
    });
    await assert.rejects(page.evaluate(()=>window.solutions.request("open",{id:"com.matiq.fixture"})),/cleanup needs retry/);
    const failed=await page.evaluate(()=>window.solutions.request("state"));
    assert.equal(failed.running[0].recovery,true);
    await assert.rejects(page.evaluate(()=>window.solutions.request("open",{id:"com.matiq.fixture"})),/cleanup is incomplete/);
    await page.evaluate(()=>window.solutions.request("close",{id:"com.matiq.fixture"}));
    assert.equal((await page.evaluate(()=>window.solutions.request("state"))).running.length,0);
    await app.evaluate(()=>{globalThis.fixtureShell.apply=globalThis.fixtureOriginalApply;delete globalThis.fixtureBrokenStatus;});
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await page.evaluate(() =>
      Promise.all([
        window.solutions.request("open", { id: "com.matiq.fixture" }),
        window.solutions.request("open", { id: "com.matiq.fixture" }),
      ]),
    );
    let tool;
    for (let i = 0; i < 100; i++) {
      tool = app
        .context()
        .pages()
        .find((p) => p.url().includes("/src/index.html"));
      if (tool) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(tool, "Installed tool workspace must be a live isolated page.");
    await finishSetup(tool);
    await page.getByRole('navigation',{name:'Local document navigation'}).getByRole('button',{name:'Document',exact:true}).waitFor();
    assert.equal(await tool.locator('.sidebar').isVisible(),false);
    await page.getByRole('button',{name:'Open app launcher'}).click();
    await page.getByRole('dialog',{name:'Installed apps'}).waitFor({state:'visible'});
    await waitOverlay(true);
    await page.getByRole('button',{name:'Open app launcher'}).click();
    await page.getByRole('dialog',{name:'Installed apps'}).waitFor({state:'hidden'});
    await waitOverlay(false);
    await page.getByRole('button',{name:'Local document settings',exact:true}).click();
    await page.getByRole('navigation',{name:'Settings sections'}).getByRole('button',{name:'Local document',exact:true}).waitFor();
    await tool.getByRole('heading',{name:'Fixture preferences',exact:true}).waitFor();
    await tool.getByLabel('Display label',{exact:true}).fill('Retain settings view');
    assert.equal((await app.evaluate(()=>globalThis.fixtureSuite.host.running.get('com.matiq.fixture').view.getBounds())).y,104);
    await menuPage('Settings');
    await page.getByRole('button',{name:'Solutions',exact:true}).waitFor();
    assert.equal((await page.evaluate(()=>window.solutions.request('state'))).selected,null);
    await page.getByRole('navigation',{name:'Settings sections'}).getByRole('button',{name:'Local document',exact:true}).click();
    await tool.getByRole('heading',{name:'Fixture preferences',exact:true}).waitFor();
    assert.equal(await tool.getByLabel('Display label',{exact:true}).inputValue(),'Retain settings view');
    await menuPage('Marketplace');await page.getByRole('table',{name:'Available tools'}).getByRole('button',{name:'Local document',exact:true}).click();await page.getByRole('button',{name:'Open',exact:true}).click();
    await tool.getByLabel('Document',{exact:true}).waitFor({state:'visible'});
    const viewBounds=await app.evaluate(()=>globalThis.fixtureSuite.host.running.get('com.matiq.fixture').view.getBounds());
    assert.equal(viewBounds.x,232);assert.equal(viewBounds.y,48);
    await tool
      .getByLabel("Document", { exact: true })
      .fill("Saved through installed tool, outside the suite source.");
    await assert.rejects(
      page.evaluate(() =>
        window.solutions.request("uninstall", { id: "com.matiq.fixture" }),
      ),
      /save your document/,
    );
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].close(),
    );
    await page.getByText(/Finish Local document.*save your document/).waitFor();
    assert.equal(
      await tool.getByLabel("Document", { exact: true }).inputValue(),
      "Saved through installed tool, outside the suite source.",
    );
    await tool.getByRole("button", { name: "Save document" }).click();
    await tool.getByText("Saved on this device.", { exact: true }).waitFor();
    assert.equal(
      await fs.readFile(
        path.join(config.profile, "tools", manifest.id, "document.txt"),
        "utf8",
      ),
      "Saved through installed tool, outside the suite source.",
    );
    await tool.evaluate(() => window.tool.request("fixture.record"));
    const chunks = tool.evaluate(async () => {
      let sent = 0;
      const end = Date.now() + 400;
      while (Date.now() < end) {
        await window.tool.request("fixture.chunk");
        sent++;
        await new Promise((r) => setTimeout(r, 5));
      }
      return sent;
    });
    await assert.rejects(
      page.evaluate(() =>
        window.solutions.request("uninstall", { id: "com.matiq.fixture" }),
      ),
      /recording|current request/,
    );
    assert.ok(
      (await chunks) > 0,
      "A rejected close must not reject recording chunks.",
    );
    await tool.evaluate(() => window.tool.request("fixture.stop"));
    const closed = tool.waitForEvent("close");
    const request = tool
      .evaluate(() => window.tool.request("fixture.close"))
      .catch((error) => {
        if (!/closed/i.test(error.message)) throw error;
      });
    await closed;
    await request;
    let closingState;
    for(let i=0;i<100;i++){
      closingState=await page.evaluate(()=>window.solutions.request("state"));
      if(!closingState.running.length)break;
      assert.equal(closingState.running[0].closing,true);
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.equal(closingState.running.length,0);
    const signedCatalog={schema:1,sequence:2,expires:new Date(Date.now()+86400000).toISOString(),tools:[entries[1]]};
    const catalogEnvelope={signed:signedCatalog,publisher:"fixture",signature:sign(signedCatalog,keys.privateKey)};
    const nextCatalog={...signedCatalog,sequence:3};
    const nextEnvelope={signed:nextCatalog,publisher:"fixture",signature:sign(nextCatalog,keys.privateKey)};
    await app.evaluate((_electron,envelopes)=>{
      const fs=globalThis.fixtureFileSystem,rename=fs.rename,previousFetch=globalThis.fetch;
      globalThis.fixtureSettingsWrites=0;
      fs.rename=async(...args)=>{if(String(args[1]).endsWith('settings.json')){globalThis.fixtureSettingsWrites++;if(globalThis.fixtureSettingsWrites===1)await new Promise(resolve=>{globalThis.fixtureReleaseSettings=resolve;});}return rename(...args);};
      globalThis.fixtureCatalogFetches=0;
      globalThis.fetch=async()=>new Response(JSON.stringify(envelopes[Math.min(globalThis.fixtureCatalogFetches++,envelopes.length-1)]),{status:200});
      globalThis.fixtureRestoreSettings=()=>{globalThis.fixtureReleaseSettings?.();fs.rename=rename;globalThis.fetch=previousFetch;};
    },[catalogEnvelope,nextEnvelope]);
    const preference=page.evaluate(()=>window.solutions.request("settings",{autoUpdates:false}));
    for(let i=0;i<100;i++){if(await app.evaluate(()=>Boolean(globalThis.fixtureReleaseSettings)))break;await new Promise(resolve=>setTimeout(resolve,20));}
    assert.equal(await app.evaluate(()=>Boolean(globalThis.fixtureReleaseSettings)),true);
    const refreshing=page.evaluate(()=>window.solutions.request("catalog.refresh"));
    for(let i=0;i<100;i++){if((await page.evaluate(()=>window.solutions.request("state"))).settings.catalogSequence===2)break;await new Promise(resolve=>setTimeout(resolve,20));}
    const overlappingRefresh=page.evaluate(()=>window.solutions.request("catalog.refresh"));
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(await app.evaluate(()=>globalThis.fixtureCatalogFetches),1,"Overlapping catalog refreshes must share one verified response.");
    assert.equal(await app.evaluate(()=>globalThis.fixtureSettingsWrites),1,"Catalog replay protection must wait behind the pending preference commit.");
    await app.evaluate(()=>globalThis.fixtureReleaseSettings());await Promise.all([preference,refreshing,overlappingRefresh]);
    const savedSettings=JSON.parse(await fs.readFile(path.join(config.profile,"settings.json"),"utf8"));
    assert.equal(savedSettings.autoUpdates,false);assert.equal(savedSettings.catalogSequence,2);
    await page.evaluate(()=>window.solutions.request("catalog.refresh"));
    assert.equal((await page.evaluate(()=>window.solutions.request("state"))).catalog.sequence,3);
    assert.equal(JSON.parse(await fs.readFile(path.join(config.profile,"catalog.json"),"utf8")).signed.sequence,3);
    await app.evaluate(()=>globalThis.fixtureRestoreSettings());
    console.log("PASS: overlapping preference and catalog writes preserve the latest replay-protection sequence.");
    await close();
    config.catalog.tools = [entries[1]];
    page = await launch();
    await menuPage('Settings');
    await page.getByRole('button',{name:'Downloads & updates',exact:true}).click();
    await page
      .getByRole("button", { name: "Download update", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Download update", exact: true })
      .click();
    await page
      .getByText("Local document update downloaded. Restart when ready.", {
        exact: true,
      })
      .waitFor();
    const registry = JSON.parse(
      await fs.readFile(
        path.join(config.profile, "tool-store/installed.json"),
        "utf8",
      ),
    );
    assert.equal(registry.tools[manifest.id].version, "0.1.0");
    assert.equal(registry.tools[manifest.id].pending.version, "0.1.1");
    const probe=path.join(config.profile,"restart-probe.json");
    const previousPid=app.process().pid;
    await fs.writeFile(probe,JSON.stringify({previousPid,id:manifest.id}));
    owned=captureTree(capture(app.process()));
    const exited=app.waitForEvent("close");
    await page.getByRole("button",{name:"Restart to apply updates",exact:true}).click().catch(error=>{if(!/closed/i.test(error.message))throw error;});
    await exited;app=null;
    for(const process of owned)await verifyStopped(process);owned=[];
    let receipt;
    for(let attempt=0;attempt<200;attempt++){
      try{receipt=JSON.parse(await fs.readFile(probe+".ready","utf8"));break;}
      catch(error){if(error.code!=="ENOENT")throw error;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(receipt,"Restart must automatically launch a new suite process.");
    restarted=captureTree(capture({pid:receipt.pid}));
    assert.notEqual(receipt.pid,previousPid);
    assert.equal(receipt.version,"0.1.1");assert.equal(receipt.pending,false);
    await fs.writeFile(probe+".stop","");
    for(const process of restarted)await verifyStopped(process);restarted=[];
    await fs.rm(probe);await fs.rm(probe+".ready");await fs.rm(probe+".stop");
    console.log("PASS: actual Restart control relaunched the suite and activated the staged tool version.");
    page = await launch();
    await overview("Local document");
    await page.getByText("Version 0.1.1", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Open", exact: true }).click();
    for (let i = 0; i < 100; i++) {
      tool = app
        .context()
        .pages()
        .find((p) => p.url().includes("/src/index.html"));
      if (tool) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await tool.getByLabel("Document", { exact: true }).waitFor();
    assert.equal(
      await tool.getByLabel("Document", { exact: true }).inputValue(),
      "Saved through installed tool, outside the suite source.",
    );
    await page.getByRole('button',{name:'MatiQ Solutions home',exact:true}).click();
    await replaceCatalog([entries[1],secondEntries[0]]);
    await overview("Other document");
    await page.getByRole("button",{name:"Install",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"Install",exact:true}).click();await page.getByText("Other document installed. Choose Open.",{exact:true}).waitFor();
    await replaceCatalog([entries[2],secondEntries[1]]);
    await app.evaluate(()=>{globalThis.fixtureDownloadURLs=[];globalThis.fixtureConfig.downloadDelayMs=30000;});
    await page.evaluate(()=>window.solutions.request("settings",{autoUpdates:true}));
    await page.evaluate(()=>{window.fixtureAutomaticUpdate=window.solutions.request("updates.check");});
    let delayedAutomatic;for(let attempt=0;attempt<100;attempt++){delayedAutomatic=await page.evaluate(()=>window.solutions.request("state"));if(delayedAutomatic.canCancelDownload)break;await new Promise(resolve=>setTimeout(resolve,20));}
    assert.equal(delayedAutomatic.canCancelDownload,true);
    assert.deepEqual(await app.evaluate(()=>globalThis.fixtureDownloadURLs),[entries[2].packages[process.platform+"-"+process.arch].url]);
    await overview("Local document");
    page.once("dialog", (d) => {assert.match(d.message(),/pause automatic downloads for all installed tools/);return d.accept();});
    await page.getByRole("button",{name:"Roll back",exact:true}).click();
    await page.locator("article.card").filter({has:page.getByRole("heading",{name:"Local document",exact:true})}).getByText("Version 0.1.0",{exact:true}).waitFor();
    const rolledBack=await page.evaluate(()=>window.solutions.request("state"));
    assert.equal(rolledBack.settings.autoUpdates,false);
    assert.equal(JSON.parse(await fs.readFile(path.join(config.profile,"settings.json"),"utf8")).autoUpdates,false);
    assert.equal(rolledBack.installed.tools[manifest.id].version,"0.1.0");
    assert.equal(rolledBack.installed.tools[manifest.id].pending,undefined);
    await page.evaluate(()=>window.fixtureAutomaticUpdate);
    const afterAutomatic=await page.evaluate(()=>window.solutions.request("state"));
    assert.equal(afterAutomatic.installed.tools[manifest.id].pending,undefined);
    assert.equal(afterAutomatic.installed.tools[secondManifest.id].pending,undefined);
    assert.deepEqual(await app.evaluate(()=>globalThis.fixtureDownloadURLs),[entries[2].packages[process.platform+"-"+process.arch].url]);
    console.log("PASS: rollback cancels/drains the delayed automatic update, restores the previous tool, durably pauses downloads and never starts the next tool update.");
    await overview('Other document');page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Uninstall',exact:true}).click();
    for(let i=0;i<100;i++){if(!(await page.evaluate(()=>window.solutions.request('state'))).installed.tools['com.matiq.fixture-second'])break;await new Promise(r=>setTimeout(r,20));}
    assert.equal((await page.evaluate(()=>window.solutions.request('state'))).installed.tools['com.matiq.fixture-second'],undefined);
    await overview('Local document');
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Uninstall", exact: true }).click();
    await page.getByRole('button',{name:'MatiQ Solutions home',exact:true}).click();
    await page
      .getByText(
        "No tools installed. Browse the marketplace to choose your first tool.",
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await fs.readFile(
        path.join(config.profile, "tools", manifest.id, "document.txt"),
        "utf8",
      ),
      "Saved through installed tool, outside the suite source.",
    );
    assert.equal(expired, false);
    console.log(
      "PASS: separate SDK tool, empty suite, explicit install, local document, staged update, restart persistence, uninstall preservation.",
    );
    await close();
    config.root=source;config.profile=path.join(root,"standalone-profile");
    page=await launch("standalone-entry.cjs");
    await finishSetup(page);
    await page.getByLabel("Document",{exact:true}).fill("Saved from the SDK standalone host.");
    await page.getByRole("button",{name:"Save document"}).click();
    await page.getByText("Saved on this device.",{exact:true}).waitFor();
    for(let i=0;i<100;i++){if(await app.evaluate(()=>Boolean(globalThis.fixtureStandalone)))break;await new Promise(resolve=>setTimeout(resolve,50));}
    await app.evaluate(()=>{
      const tool=globalThis.fixtureStandalone,original=tool.instance.status;let edited=false;
      tool.instance.status=async()=>{const snapshot=await original();if(!edited){edited=true;await tool.window.webContents.executeJavaScript("document.querySelector('textarea').value='An edit arriving during the close check.';document.querySelector('textarea').dispatchEvent(new Event('input',{bubbles:true}))");}return snapshot;};
    });
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
    for(let i=0;i<100;i++){if(await app.evaluate(()=>Boolean(globalThis.fixtureCloseError)))break;await new Promise(resolve=>setTimeout(resolve,50));}
    assert.match(await app.evaluate(()=>globalThis.fixtureCloseError),/save your document/);
    assert.equal(await page.evaluate(()=>document.documentElement.inert),false);
    assert.equal(await page.getByLabel("Document",{exact:true}).inputValue(),"An edit arriving during the close check.");
    await page.getByRole("button",{name:"Save document"}).click();await page.getByText("Saved on this device.",{exact:true}).waitFor();
    assert.equal(await fs.readFile(path.join(config.profile,"document.txt"),"utf8"),"An edit arriving during the close check.");
    await close();
    console.log("PASS: SDK standalone saves locally and refuses a final edit arriving during shutdown.");
    async function recordingQuit(form) {
      const savedRecording=path.join(root,'quit-'+form+'.txt');
      for(let i=0;i<100;i++){if(await app.evaluate((_,form)=>form==='standalone'?Boolean(globalThis.fixtureStandalone):Boolean(globalThis.fixtureSuite?.host.running.size),form))break;await new Promise(resolve=>setTimeout(resolve,20));}
      await app.evaluate(({dialog},input)=>{
        const instance=input.form==='standalone'?globalThis.fixtureStandalone.instance:[...globalThis.fixtureSuite.host.running.values()][0].instance;
        const fs=globalThis.fixtureFileSystem;globalThis.fixtureRecording=true;globalThis.fixtureQuitChoice=0;globalThis.fixtureQuitPrompts=[];globalThis.fixtureCloseError='';globalThis.fixtureFailSave=false;
        instance.status=async()=>({busy:globalThis.fixtureRecording,recording:globalThis.fixtureRecording,reason:'recording controlled fixture'});
        instance.stopAndSave=async()=>{if(globalThis.fixtureFailSave)throw Error('Controlled save failure: keep the app open.');await new Promise(resolve=>setTimeout(resolve,100));await fs.writeFile(input.file+'.tmp','Recorded fixture buffers saved before exit.');await fs.rename(input.file+'.tmp',input.file);globalThis.fixtureRecording=false;};
        dialog.showMessageBox=async(_parent,options)=>{globalThis.fixtureQuitPrompts.push(options);return {response:globalThis.fixtureQuitChoice};};
        dialog.showErrorBox=(_title,detail)=>{globalThis.fixtureCloseError=detail;};
      },{form,file:savedRecording});
      await app.evaluate(({app})=>{setImmediate(()=>app.quit());});
      for(let i=0;i<100;i++){if(await app.evaluate(()=>globalThis.fixtureQuitPrompts.length))break;await new Promise(resolve=>setTimeout(resolve,20));}
      assert.equal(await app.evaluate(()=>globalThis.fixtureRecording),true);assert.equal(app.process().exitCode,null);
      assert.deepEqual(await app.evaluate(()=>globalThis.fixtureQuitPrompts[0].buttons),['Keep recording','Stop, save, and quit']);
      await app.evaluate(({app})=>{globalThis.fixtureQuitChoice=1;globalThis.fixtureFailSave=true;setImmediate(()=>app.quit());});
      for(let i=0;i<100;i++){if(await app.evaluate(()=>globalThis.fixtureCloseError))break;await new Promise(resolve=>setTimeout(resolve,20));}
      assert.match(await app.evaluate(()=>globalThis.fixtureCloseError),/Controlled save failure/);assert.equal(app.process().exitCode,null);assert.equal(await app.evaluate(()=>globalThis.fixtureRecording),true);
      owned=captureTree(capture(app.process()));const exited=new Promise(resolve=>app.process().once('exit',resolve));
      await app.evaluate(({app})=>{globalThis.fixtureFailSave=false;setImmediate(()=>app.quit());});await exited;
      assert.equal(await fs.readFile(savedRecording,'utf8'),'Recorded fixture buffers saved before exit.');
      for(const process of owned)await verifyStopped(process);app=null;owned=[];
      console.log('PASS: '+form+' Quit warns, cancellation preserves recording, save failure prevents exit, and confirmed Quit awaits saved data.');
    }
    page=await launch('standalone-entry.cjs');await recordingQuit('standalone');
    config.profile=path.join(root,'quit-suite-profile');config.catalog.tools=[entries[0]];
    page=await launch();await menuPage('Marketplace');await page.getByRole('button',{name:'Local document',exact:true}).click();
    await page.getByRole('button',{name:'Install',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Install',exact:true}).click();await page.getByText('Local document installed. Choose Open.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Open',exact:true}).click();
    await page.evaluate(()=>window.solutions.request('open',{id:'com.matiq.fixture'}));
    await recordingQuit('suite');

  } catch (error) {
    if (app) {
      try {
        const pages = [];
        for (const page of app.context().pages())
          pages.push({
            url: page.url(),
            text: (await page.locator("body").innerText()).slice(-6000),
          });
        console.error("Fixture page diagnostics:", JSON.stringify(pages));
      } catch (diagnostic) {
        console.error("Fixture diagnostics unavailable:", diagnostic.message);
      }
    }
    throw error;
  } finally {
    clearTimeout(watchdog);
    if(!restarted.length){try{const receipt=JSON.parse(await fs.readFile(path.join(root,"profile/restart-probe.json.ready"),"utf8"));restarted=captureTree(capture({pid:receipt.pid}));}catch(error){if(error.code!=="ENOENT")console.error("Restart cleanup inspection:",error.message);}}
    if(restarted.length){await fs.writeFile(path.join(root,"profile/restart-probe.json.stop"),"");for(const owned of restarted){try{process.kill(owned.pid,"SIGTERM");}catch(error){if(error.code!=="ESRCH")throw error;}}for(const owned of restarted)await verifyStopped(owned);}
    if (app) {
      await app.evaluate(()=>globalThis.fixtureRestoreSettings?.()).catch(error=>console.error("Settings fixture restoration failed:",error.message));
      owned = captureTree(capture(app.process()));
      try {
        await app.close();
      } finally {
        for (const process of owned) await verifyStopped(process);
      }
    }
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
