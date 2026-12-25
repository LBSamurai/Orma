import AppKit
import WebKit

final class MonitorApp: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    let agents=AgentChannel()
    var agentDirectory=AgentChannel.directory
    weak var sections:NSSegmentedControl?
    var currentPage="robot", sessionMode="off", documentState="0001"
    var closeRequested=false,closeApproved=false,modal=false
    var window:NSWindow!
    var web:WKWebView!
    var worker:Process?
    var processor:Process?
    var jobID=""
    var readingLidar=false
    var capturing=false,capturePending=false,savingCapture=false
    var liveProfile:[String:Any]?
    var pipe:FileHandle?
    var token=UUID()
    var mainPage:URL!
    var stopping=false, gotEnd=false
    var pending=[String:Any]()
    var timer:Timer?
    var rendering=false
    let vault=Keychain()
    let storage=DispatchQueue(label:"local.orma.portachiavi",qos:.userInitiated)
    var pendingLogin:Data?
    let rooms=DispatchQueue(label:"local.orma.rooms",qos:.utility)
    let vision=DispatchQueue(label:"local.orma.vision",qos:.userInitiated)
    var detecting=false, awaiting=false
    weak var confirmation:NSWindow?
    var driveApproval:DriveApproval?
    var driveArmed=false
    var driveHold:DriveHold?
    var driveEvents:Any?
    var driving=false
    lazy var commands=ManualCommand.load(resources.appendingPathComponent("dimos/panel/commands.json"))
    var lastVision=0.0,lastStatus=0.0
    var latest=[String:Any]()
    var checking=false
    var storedLogin=false
    func discardLogin(){
        if var d=pendingLogin {pendingLogin=nil;d.resetBytes(in:0..<d.count)}
    }
    let resources = Bundle.main.resourceURL!
    func applicationDidFinishLaunching(_ notification: Notification) {
        let main=NSMenu()
        let item=NSMenuItem();main.addItem(item)
        let menu=NSMenu()
        for (label,key,page) in [("About Orma","","about"),("Settings…",",","settings"),("Codex and AI agents…","","agents")] {
            let entry=menu.addItem(withTitle:label,action:#selector(shortcut(_:)),keyEquivalent:key)
            entry.target=self;entry.representedObject=page
        }
        menu.addItem(.separator())
        menu.addItem(withTitle:"Hide Orma", action:#selector(NSApplication.hide(_:)), keyEquivalent:"h")
        menu.addItem(withTitle:"Quit Orma", action:#selector(NSApplication.terminate(_:)), keyEquivalent:"q")
        item.submenu=menu
        let edit=NSMenuItem(); main.addItem(edit); let ed=NSMenu(title:"Edit")
        for (t,a,k) in [("Select All","selectAll:","a"),("Copy","copy:","c"),("Paste","paste:","v"),("Cut","cut:","x")] {
            ed.addItem(withTitle:t,action:Selector(a),keyEquivalent:k)
        }
        edit.submenu=ed
        let view=NSMenuItem();main.addItem(view);let vm=NSMenu(title:"View")
        for (label,key,page) in [("Robot","1","robot"),("Rooms","2","rooms"),("Simulation","3","service"),("Drive","4","manual"),("Search commands…","f","search")] {
            let nav=vm.addItem(withTitle:label,action:#selector(shortcut(_:)),keyEquivalent:key)
            nav.target=self;nav.representedObject=page
        }
        view.submenu=vm
        ed.addItem(.separator())
        let save=ed.addItem(withTitle:"Save a copy of the map",action:#selector(shortcut(_:)),keyEquivalent:"s")
        save.target=self;save.representedObject="save"
        let account=NSMenuItem();main.addItem(account);let am=NSMenu(title:"Account")
        am.addItem(withTitle:"Enter new credentials…",action:#selector(newLogin),keyEquivalent:"").target=self
        am.addItem(withTitle:"Forget credentials…",action:#selector(forget),keyEquivalent:"").target=self
        account.submenu=am
        let win=NSMenuItem();main.addItem(win);let wm=NSMenu(title:"Window")
        wm.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        wm.addItem(withTitle:"Minimize",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        win.submenu=wm
        NSApp.mainMenu=main
        let cfg=WKWebViewConfiguration()
        cfg.websiteDataStore=WKWebsiteDataStore.nonPersistent()
        cfg.mediaTypesRequiringUserActionForPlayback=[]
        cfg.userContentController.add(self,name:"go2")
        cfg.preferences.javaScriptCanOpenWindowsAutomatically=false
        let visible=NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1280,height:800)
        let frame=NSRect(x:0,y:0,width:min(1320,visible.width-65),height:min(820,visible.height-70))
        window=NSWindow(contentRect:frame,styleMask:[.titled,.miniaturizable,.resizable,.closable],backing:.buffered,defer:false)
        window.title="Orma"; window.titleVisibility = .hidden;window.titlebarAppearsTransparent=true
        window.appearance=NSAppearance(named:.aqua)
        window.contentMinSize=NSSize(width:930,height:625);window.isReleasedWhenClosed=false
        configureUI(cfg)
        window.center();window.delegate=self
        web=WKWebView(frame:frame,configuration:cfg);web.navigationDelegate=self
        window.contentView=web
        mainPage=resources.appendingPathComponent("index.html")
        web.loadFileURL(mainPage,allowingReadAccessTo:resources)
        window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true)
        // Local events can only end a hold. WebKit and the native confirmation
        // are both required to start it.
        driveEvents=NSEvent.addLocalMonitorForEvents(matching:[.keyUp,.keyDown,.flagsChanged,
                                                               .leftMouseUp,.leftMouseDown,.rightMouseDown,.otherMouseDown]){[weak self] event in
            if let self,let hold=self.driveHold,hold.endsHold(event){
                self.releaseDrive(disarm:false)
            }
            return event
        }
        NotificationCenter.default.addObserver(self,selector:#selector(revokeDrive),name:NSMenu.didBeginTrackingNotification,object:nil)
        timer=Timer.scheduledTimer(withTimeInterval:0.045,repeats:true){[weak self] _ in self?.flush()}
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void){
        decisionHandler(action.request.url?.standardizedFileURL==mainPage.standardizedFileURL ? .allow:.cancel)
    }
    @objc func shortcut(_ item:NSMenuItem){
        guard window.attachedSheet==nil,let value=item.representedObject as? String else{return}
        navigate(value)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        endSharing()
        modal=false;documentState="0001";currentPage="robot";closeRequested=false
        stop();web.loadFileURL(mainPage,allowingReadAccessTo:resources)
    }
    func userContentController(_ c: WKUserContentController,didReceive msg: WKScriptMessage){
        guard msg.frameInfo.isMainFrame,msg.webView===web,web.url?.standardizedFileURL==mainPage.standardizedFileURL, let action=msg.body as? String else{return}
        if action.hasPrefix("scan3d:"){scanAction(action);return}
        if action.hasPrefix("agents:"){agentAction(action);return}
        if updateInterface(action){return}
        if action.hasPrefix("save:"){loadRooms(String(action.dropFirst(5)));return}
        if action=="stopmove" {halt();return}
        if action=="release" || action=="disarm" {releaseDrive(disarm:action=="disarm");return}
        if action.hasPrefix("hold:"){jog(String(action.dropFirst(5)));return}
        if commands[action] != nil {confirm(action);return}
        if action=="stop"{stop()}
        if action=="start" && worker==nil && window.attachedSheet==nil && !checking && !modal {start()}
        if action=="manage" && window.attachedSheet==nil && !checking {manage()}
    }
    func webView(_ webView: WKWebView,didFinish navigation:WKNavigation!){
        loadRooms()
        storage.async{[weak self] in
            guard let self=self else{return}
            let saved=self.vault.present()
            DispatchQueue.main.async{self.relay(["kind":"account","saved":saved])}
        }
    }
    func notice(_ title:String,_ message:String){
        let a=NSAlert();a.messageText=title;a.informativeText=message
        a.addButton(withTitle:"OK");a.beginSheetModal(for:window)
    }
    func start(){
        guard processor==nil else{notice("Reconstruction in progress","Wait for processing to finish or stop it in Rooms → 3D scenes before connecting.");return}
        checking=true
        storage.async{[weak self] in
            guard let self=self else{return}
            do{
                let result=try self.vault.load()
                DispatchQueue.main.async{
                    self.checking=false
                    if let data=result {self.connect(data,remember:false,saved:true)}
                    else {self.ask()}
                }
            }catch{
                DispatchQueue.main.async{
                    self.checking=false
                    self.notice("Keychain unavailable","Retry or use Account → Enter new credentials to sign in manually.")
                }
            }
        }
    }
    func manage(){
        let a=NSAlert()
        a.messageText="Unitree sign-in"
        a.informativeText="Orma saves your email and password in Keychain only if you choose to. Disconnect to update them. You always start the connection yourself."
        a.addButton(withTitle:"Close")
        if worker==nil {a.addButton(withTitle:"Enter credentials…")}
        a.addButton(withTitle:"Forget credentials…")
        let canEdit=worker==nil
        a.beginSheetModal(for:window){[weak self] choice in
            if canEdit && choice == .alertSecondButtonReturn {self?.newLogin()}
            else if choice == (canEdit ? .alertThirdButtonReturn:.alertSecondButtonReturn){self?.forget()}
        }
    }
    @objc func newLogin(){
        guard window.attachedSheet==nil,!checking else{return}
        guard processor==nil else{notice("Reconstruction in progress","Wait for processing to finish.");return}
        guard worker==nil else {notice("Session in progress","Disconnect before changing credentials.");return}
        ask()
    }
    @objc func forget(){
        guard window.attachedSheet==nil,!checking else{return}
        let a=NSAlert()
        a.messageText="Forget credentials on this Mac?"
        a.informativeText="Removes only the credentials saved by Orma in Keychain. Your Unitree account and current session stay active."
        a.addButton(withTitle:"Cancel");a.addButton(withTitle:"Forget").hasDestructiveAction=true
        a.beginSheetModal(for:window){[weak self] choice in
            guard choice == .alertSecondButtonReturn, let self=self else{return}
            self.discardLogin();self.checking=true
            self.storage.async{
                let ok=(try? self.vault.remove()) != nil
                DispatchQueue.main.async{
                    self.checking=false
                    if ok {self.relay(["kind":"account","saved":false])}
                    else {self.notice("Removal failed","Check Keychain on this Mac and try again.")}
                }
            }
        }
    }
    func rememberAfterConnection(){
        guard let data=pendingLogin else{return}
        pendingLogin=nil
        storage.async{[weak self] in
            guard let self=self else{return}
            let ok=(try? self.vault.save(data)) != nil
            DispatchQueue.main.async{
                if ok {self.relay(["kind":"account","saved":true])}
                else {self.notice("Save unconfirmed","Connected, but Orma could not verify the saved credentials in Keychain.")}
            }
        }
    }
    func ask(){
        let alert=NSAlert()
        alert.messageText="Connect Orma"
        alert.informativeText="Use the Unitree account paired with your Go2 PRO. Close Unitree Go on your phone.\n\nVideo and LiDAR run for up to one hour. LiDAR may stay on. Drive opens after connection. Motion requires confirmation. StopMove is sent immediately and cannot guarantee a stop. Simulation moves only a marker."
        let form=NSView(frame:NSRect(x:0,y:0,width:360,height:164))
        let email=NSTextField(frame:NSRect(x:0,y:130,width:360,height:29))
        let secret=NSSecureTextField(frame:NSRect(x:0,y:92,width:360,height:29))
        let save=NSButton(checkboxWithTitle:"Save in Keychain",target:nil,action:nil)
        save.frame=NSRect(x:0,y:56,width:360,height:24);save.state = .on
        secret.nextKeyView=save
        email.placeholderString="Unitree email";secret.placeholderString="Unitree password"
        email.bezelStyle = .roundedBezel;secret.bezelStyle = .roundedBezel
        email.nextKeyView=secret;email.isAutomaticTextCompletionEnabled=false
        let note=NSTextField(wrappingLabelWithString:"Third-party dimOS connector\nHTTPS sign-in at global-robot-api.unitree.com")
        note.frame=NSRect(x:0,y:3,width:356,height:40);note.font = .systemFont(ofSize:12);note.textColor = .secondaryLabelColor
        form.addSubview(email);form.addSubview(secret);form.addSubview(save);form.addSubview(note)
        alert.accessoryView=form
        alert.addButton(withTitle:"Connect");alert.addButton(withTitle:"Cancel")
        alert.window.initialFirstResponder=email
        alert.beginSheetModal(for: window){[weak self] choice in
            defer { email.stringValue="";secret.stringValue="" }
            guard choice == .alertFirstButtonReturn, let self=self else{return}
            let e=email.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
            guard e.contains("@"),!secret.stringValue.isEmpty,
                var payload=try? JSONSerialization.data(withJSONObject:[e,secret.stringValue]),payload.count<4000
                else {self.relay(["kind":"error","code":"account"]);return}
            self.connect(payload,remember:save.state == .on,saved:false)
            payload.resetBytes(in:0..<payload.count)
        }
    }
    func relay(_ value:[String:Any]){
        web.callAsyncJavaScript("if(window.receive) window.receive(data)",arguments:["data":value],in:nil,in:.page,completionHandler:nil)
    }
    func flush(){
        guard !rendering,!pending.isEmpty else{return}
        let messages=["status","sport","pose","health","cloud","video","alive"].compactMap{pending[$0]}
        pending.removeAll();rendering=true
        web.callAsyncJavaScript("if(window.receive) frames.forEach(window.receive)",arguments:["frames":messages],in:nil,in:.page){[weak self] _ in self?.rendering=false}
    }
    func connect(_ data:Data,remember:Bool,saved:Bool){
        guard worker==nil,processor==nil else{return}
        let base=projectWork.appendingPathComponent("dimos")
        let py=base.appendingPathComponent(".venv/bin/python")
        let file=resources.appendingPathComponent("dimos/panel/sensors.py")
        guard FileManager.default.isExecutableFile(atPath:py.path),FileManager.default.fileExists(atPath:file.path) else{relay(["kind":"error","code":"install"]);return}
        let task=Process(),inbox=Pipe(),outbox=Pipe()
        task.executableURL=py;task.arguments=["-I","-B",file.path,"--app"]
        task.currentDirectoryURL=base
        task.environment=["HOME":NSHomeDirectory(),"PATH":"/usr/bin:/bin:/usr/sbin:/sbin","LANG":"en_US.UTF-8"]
        task.standardInput=inbox;task.standardOutput=outbox;task.standardError=FileHandle.nullDevice
        let ticket=UUID()
        latest=[:];lastStatus=0;awaiting=false;driveApproval=nil;driveArmed=false;driveHold=nil;driving=false;token=ticket;stopping=false;gotEnd=false;pending.removeAll();storedLogin=saved
        discardLogin()
        if remember {pendingLogin=data}
        relay(["kind":"phase","text":"account"])
        do{
            try task.run()
            worker=task;pipe=inbox.fileHandleForWriting
            var line=data;line.append(10)
            defer {line.resetBytes(in:0..<line.count)}
            try pipe?.write(contentsOf:line)
        }catch{
            discardLogin()
            if task.isRunning{task.terminate()}
            worker=nil;pipe=nil;relay(["kind":"error","code":"install"]);return
        }
        let reader=outbox.fileHandleForReading
        DispatchQueue.global(qos:.userInitiated).async{ [weak self] in
            var buffer=Data()
            while true{
                let chunk=reader.availableData
                if chunk.isEmpty {break}
                buffer.append(chunk)
                if buffer.count>2500000{break}
                while let pos=buffer.firstIndex(of:10){
                    let line=Data(buffer[..<pos]);buffer.removeSubrange(...pos)
                    if let obj=try? JSONSerialization.jsonObject(with:line) as? [String:Any],
                       let key=obj["kind"] as? String {
                        DispatchQueue.main.sync{
                            guard let host=self,host.token==ticket,!host.stopping else{return}
                            if ["phase","error","closed","connected"].contains(key){
                                if key=="connected" {host.rememberAfterConnection()}
                                if key=="error" || key=="closed" {
                                    host.discardLogin();host.pending.removeAll();host.gotEnd=true
                                    host.dismissConfirmation()
                                }
                                if key=="error" && host.storedLogin && (obj["code"] as? String)=="account"{
                                    host.relay(["kind":"error","code":"saved"]);return
                                }
                                host.relay(obj)
                            }else if ["status","sport","cloud","pose","health","video","alive"].contains(key) {
                                if key=="status" {
                                    host.latest=obj
                                    host.lastStatus=ProcessInfo.processInfo.systemUptime
                                    host.checkDriveApproval()
                                }
                                if key=="video",let frame=obj["jpeg"] as? String {host.inspect(frame)}
                                host.pending[key]=obj
                            }else if key=="capture3d" {
                                if ["ready","error"].contains(obj["state"] as? String ?? ""){host.capturing=false;host.savingCapture=false}
                                if let profile=host.liveProfile,let id=obj["id"] as? String,ScanFiles.valid(id){
                                    var status=obj
                                    status["profile"]=profile
                                    host.relay(status)
                                }else{host.relay(obj)}
                            }else if key=="action" || key=="halt" {
                                if key=="halt"{host.awaiting=false}
                                if key=="action" {
                                    host.awaiting=(obj["result"] as? String)=="sending"
                                    if !host.awaiting {host.driving=false;host.driveHold=nil}
                                    if obj["driveArmed"] as? Bool==false || obj["locked"] as? Bool==true {host.driveArmed=false}
                                    if (obj["result"] as? String)=="armed" &&
                                        (!host.driveArmed || !host.foreground || host.currentPage != "manual" || host.modal) {
                                        host.driveArmed=false
                                        try? host.pipe?.write(contentsOf:Data("disarm\n".utf8))
                                        host.relay(["kind":"action","direction":"drive","result":"cancel","driveArmed":false]);return
                                    }
                                    host.latest=[:];host.pending["status"]=nil
                                }
                                host.relay(obj)
                            }
                        }
                    }
                }
            }
            try? reader.close()
            DispatchQueue.main.async{
                guard let host=self,host.token==ticket else{return}
                if task.isRunning && !host.gotEnd { task.terminate() }
                host.capturing=false;host.capturePending=false;host.savingCapture=false;host.worker=nil;host.pipe=nil;host.pending.removeAll();host.discardLogin()
                host.releaseDrive(disarm:true)
                host.dismissConfirmation()
                if host.stopping{host.relay(["kind":"closed"])}
                else if !host.gotEnd{host.relay(["kind":"error","code":"lost"])}
            }
        }
    }
    func stop(){
        releaseDrive(disarm:true)
        endCapture()
        discardLogin()
        dismissConfirmation()
        guard let task=worker else {relay(["kind":"closed"]);return}
        stopping=true;pending.removeAll()
        try? pipe?.write(contentsOf:Data("stop\n".utf8))
        try? pipe?.close();pipe=nil
        DispatchQueue.main.asyncAfter(deadline:.now()+4){
            if task.isRunning{ task.terminate() }
        }
    }
    func suspendService(){
        releaseDrive(disarm:true)
        endCapture()
        dismissConfirmation()
        relay(["kind":"suspend"])
    }
    @objc func revokeDrive(_ notification:Notification){
        if driveApproval != nil || driveArmed || driving {releaseDrive(disarm:true);relay(["kind":"disarmed"])}
    }
    func applicationDidResignActive(_ notification:Notification){revokeDrive(notification)}
    func windowDidResignKey(_ notification:Notification){revokeDrive(notification)}
    func windowDidMiniaturize(_ notification:Notification){suspendService()}
    func applicationDidHide(_ notification:Notification){suspendService()}
    func windowWillClose(_ notification:Notification){closeApproved=true;endSharing();stop()}
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
    func applicationWillTerminate(_ notification:Notification){endSharing();if processor?.isRunning==true{processor?.terminate()};if !stopping{stop()}}
}
@main struct Orma {
    @MainActor static func main(){
        signal(SIGPIPE,SIG_IGN)
        let app=NSApplication.shared
        let delegate=MonitorApp()
        app.delegate=delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate){app.run()}
    }
}
