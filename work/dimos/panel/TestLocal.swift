import AppKit
import Vision
import WebKit
// Render the design viewport even when the Dock limits the visible desktop.
final class TestWindow:NSWindow {
    override func constrainFrameRect(_ frameRect:NSRect,to screen:NSScreen?)->NSRect{frameRect}
}
final class Offline: NSObject, WKScriptMessageHandler {
    weak var host:MonitorApp?
    var sent=[String]()
    func userContentController(_ c: WKUserContentController,didReceive msg: WKScriptMessage){
        guard let action=msg.body as? String else{return}
        if ["ui:","tab:","document:","modal:","focusSettings"].contains(where:action.hasPrefix) {
            _=host?.updateInterface(action)
        }else if ["scan3d:splat:example","scan3d:cloud:example"].contains(action) {
            host?.scanAction(action)
        }else if action=="scan3d:list" {
            precondition(host?.modal==true && host?.currentPage=="rooms" && host?.sessionMode=="off")
            host?.relay(["kind":"scans3d","items":[],"job":""])
        }else {sent.append(action)}
    }
}
@main struct TestLocal {
    @MainActor static func main() throws {
        let dir=FileManager.default.temporaryDirectory.appendingPathComponent("OrmaTest-"+UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:dir)}
        let room=Room(v:1,name:"Living room",grid:String(repeating:"1",count:25600),base:12000,stops:[420,3124],zones:[566],demo:true)
        let json=String(decoding:try JSONEncoder().encode(room),as:UTF8.self)
        let a=RoomStore.save(json,at:dir), b=RoomStore.save(json,at:dir)
        precondition(a != nil && b != nil && a != b)
        let list=RoomStore.read(dir)
        precondition(list.count==2)
        let saved=list[0]["room"] as! [String:Any]
        precondition(saved["name"] as? String=="Living room")
        precondition(RoomStore.save("{}",at:dir)==nil)
        precondition(RoomStore.save(json.replacingOccurrences(of:"12000",with:"-3"),at:dir)==nil)
        precondition(RoomStore.read(dir).count==2)
        let house=Room(v:2,name:"Test home",grid:String(repeating:"1",count:480*480),base:115440,stops:[115542],zones:[100001],demo:false)
        var classified=Room(v:2,name:"Quote",grid:"34"+String(house.grid.dropFirst(2)),base:115440,stops:[],zones:[],demo:false)
        precondition(!classified.valid())
        classified.refined=true
        precondition(classified.valid())
        let extended=String(decoding:try JSONEncoder().encode(house),as:UTF8.self)
        precondition(RoomStore.save(extended,at:dir) != nil)
        precondition(RoomStore.save(extended.replacingOccurrences(of:"115542",with:"230400"),at:dir)==nil)
        let maps=RoomStore.read(dir)
        precondition(maps.count==3 && maps.contains{($0["room"] as? [String:Any])?["grid"] as? String==house.grid})
        print("Local room and home storage passed")
        let img=try Data(contentsOf:URL(fileURLWithPath:"ui/kitchen.png"))
        let req=VNDetectHumanRectanglesRequest()
        req.upperBodyOnly=true
        try VNImageRequestHandler(data:img,options:[:]).perform([req])
        print("Vision results on synthetic image",req.results?.count ?? 0)
        try checkPanel()
    }

    #if TEST_LOCALE
    @MainActor static func check3D() throws {
        // This build uses a unique, temporary HOME for the archive and worker.
        // Never start the live monitor, open a real scan or access the keychain.
        let fm=FileManager.default, home=ScanFiles.userHome, root=ScanFiles.home
        precondition(home.deletingLastPathComponent().standardizedFileURL.path==fm.temporaryDirectory.standardizedFileURL.path)
        precondition(home.lastPathComponent.hasPrefix("OrmaTest-") && !fm.fileExists(atPath:home.path))
        precondition(root.standardizedFileURL.path.hasPrefix(home.path+"/"))
        try fm.createDirectory(at:home,withIntermediateDirectories:false)
        let host=MonitorApp()
        defer {
            if let job=host.processor,job.isRunning {job.terminate();job.waitUntilExit()}
            try? fm.removeItem(at:home)
        }
        let config=WKWebViewConfiguration()
        config.websiteDataStore=WKWebsiteDataStore.nonPersistent()
        host.window=TestWindow(contentRect:NSRect(x:0,y:0,width:400,height:300),styleMask:.borderless,backing:.buffered,defer:false)
        host.web=WKWebView(frame:host.window.contentView!.bounds,configuration:config)
        host.window.contentView=host.web
        host.web.loadHTMLString("<script>window.received=[];window.receive=x=>received.push(x)</script>",baseURL:nil)
        func wait(_ expression:String, seconds:TimeInterval=10) throws {
            let deadline=Date().addingTimeInterval(seconds)
            var waiting=false, passed=false
            while !passed && deadline.timeIntervalSinceNow>0 {
                if !waiting {
                    waiting=true
                    host.web.evaluateJavaScript(expression){ value,_ in
                        passed=value as? Bool==true
                        waiting=false
                    }
                }
                RunLoop.current.run(until:Date().addingTimeInterval(0.05))
            }
            if !passed {throw NSError(domain:"TestLocal.Scan3D",code:1,userInfo:[NSLocalizedDescriptionKey:expression])}
        }
        try wait("typeof window.receive==='function'")
        let pipe=Pipe()
        host.pipe=pipe.fileHandleForWriting
        host.currentPage="manual"
        host.scanAction("scan3d:start")
        try wait("received.some(x=>x.kind==='capture3d' && x.state==='error' && x.code==='stale')")
        precondition(!host.capturing && host.worker==nil && host.window.attachedSheet==nil)
        host.scanAction("scan3d:end")
        host.capturing=true;host.capturePending=true
        host.scanAction("scan3d:end")
        precondition(!host.capturing && !host.capturePending)
        host.capturing=true
        host.scanAction("scan3d:end")
        host.scanAction("scan3d:end")
        try pipe.fileHandleForWriting.close()
        host.pipe=nil
        let sent=try pipe.fileHandleForReading.readToEnd()
        precondition(sent==Data("end3d\n".utf8))
        host.savingCapture=false
        precondition(!fm.fileExists(atPath:root.path))

        // Generate a genuine capture with three distinct synthetic points
        // and one duplicate. This intentionally cannot launch Brush.
        let fixture=Process()
        fixture.executableURL=host.projectWork.appendingPathComponent("dimos/.venv/bin/python")
        fixture.environment=["HOME":home.path,"PATH":"/usr/bin:/bin:/usr/sbin:/sbin","LANG":"en_US.UTF-8"]
        fixture.standardInput=FileHandle.nullDevice
        fixture.standardError=FileHandle.nullDevice
        fixture.standardOutput=FileHandle.nullDevice
        fixture.arguments=["-I","-B","-c","""
            import sys,json,numpy as np
            from pathlib import Path
            sys.path.insert(0,str(Path.cwd()))
            import capture as a
            assert a.ROOT == Path(sys.argv[1])
            scan=a.Capture()
            scan.start()
            scan.cloud(1.,np.array([[0,0,0],[1,0,0],[1,0,0],[1,1,1]]),{},.05)
            scan.stop()
            scan.worker.join(5)
            assert scan.report()['state']=='ready'
            path=scan.path/'manifest.json'
            item=json.loads(path.read_bytes())
            item.update(path='private-marker',jpeg='private-marker',pose=[1,2,3])
            path.write_text(json.dumps(item))
            """,root.path]
        try fixture.run()
        fixture.waitUntilExit()
        precondition(fixture.terminationStatus==0)
        let items=ScanFiles.list()
        precondition(items.count==1 && items[0]["points"] as? Int==4)
        let id=items[0]["id"] as! String, dir=ScanFiles.folder(id)!
        let filtered=ScanFiles.sanitize(["code":"../../escape","stage":"a/filename","points":Double.nan,
                                         "frames":-1,"jpeg":"private-marker","pose":[0,1,0]])
        precondition(filtered.isEmpty)
        for bad in ["",id+"/..","../"+id,String(id.dropLast()),String(repeating:"A",count:32)] {
            precondition(!ScanFiles.valid(bad) && ScanFiles.folder(bad)==nil)
        }
        let alias=root.appendingPathComponent(String(repeating:"c",count:32))
        try fm.createSymbolicLink(at:alias,withDestinationURL:dir)
        precondition(ScanFiles.folder(alias.lastPathComponent)==nil)
        let profile=dir.appendingPathComponent("calibration.json")
        try fm.createSymbolicLink(at:profile,withDestinationURL:dir.appendingPathComponent("manifest.json"))
        precondition(ScanFiles.json(profile)==nil && ScanFiles.list().count==1)
        try fm.removeItem(at:profile)
        host.currentPage="rooms";host.modal=true
        host.sessionMode="connected"
        host.scanAction("scan3d:direct:"+id)
        precondition(host.processor==nil && !host.readingLidar)
        host.scanAction("scan3d:generate:"+id)
        precondition(host.processor==nil)
        host.scanAction("scan3d:generateQuick:"+id)
        precondition(host.processor==nil)
        host.sessionMode="off"
        host.scanAction("scan3d:list")
        try wait("received.some(x=>x.kind==='scans3d' && x.items.length===1 && x.items[0].points===4)")
        host.scanAction("scan3d:direct:"+id)
        precondition(host.processor != nil && host.readingLidar)
        try wait("received.some(x=>x.kind==='direct3d' && x.code==='ok' && atob(x.data).length===68)",seconds:30)
        precondition(host.processor==nil && !host.readingLidar && !fm.fileExists(atPath:dir.appendingPathComponent("preview.bin").path))
        host.scanAction("scan3d:generate:"+id)
        let job=host.processor
        precondition(job != nil && host.jobID==id)
        host.scanAction("scan3d:generate:"+id)
        precondition(host.processor===job)
        try wait("received.some(x=>x.kind==='reconstruction' && x.stage==='done' && x.code==='fewFrames' && x.points===3 && x.splats===0)",seconds:40)
        precondition(host.processor==nil && host.jobID.isEmpty)
        let preview=dir.appendingPathComponent("preview.bin")
        precondition(ScanFiles.read(preview,limit:48)?.count==48 && ScanFiles.read(preview,limit:47)==nil)
        host.scanAction("scan3d:cloud:"+id)
        try wait("received.some(x=>x.kind==='view3d' && x.mode==='cloud' && atob(x.data).length===48)")
        // Exercise the second viewer stride with one synthetic Gaussian.
        let splat=dir.appendingPathComponent("preview.splat")
        var blob=[Float(1),2,3,0.1,0.1,0.1].withUnsafeBytes{Data($0)}
        blob.append(contentsOf:[90,80,70,255,255,128,128,128])
        try blob.write(to:splat)
        let coefficients=dir.appendingPathComponent("preview.sh")
        try Data(repeating:128,count:24).write(to:coefficients)
        let poses=dir.appendingPathComponent("views.json")
        try Data("[[0,0,0,0,0,0,1,55,1.6,0.65,0.5,0.5]]".utf8).write(to:poses)
        host.scanAction("scan3d:splat:"+id)
        try wait("received.some(x=>x.kind==='view3d' && x.mode==='splat' && atob(x.data).length===32 && atob(x.sh).length===24 && x.views[0].length===12)")
        try Data([1]).write(to:splat)
        host.scanAction("scan3d:splat:"+id)
        try wait("received.some(x=>x.kind==='view3d' && x.mode==='splat' && x.data==='')")
        try wait("!JSON.stringify(received).includes('private-marker') && received.every(x=>!('path' in x) && !('jpeg' in x))")
        print("Private capture and offline reconstruction passed")
    }
    #endif

    @MainActor static func checkPanel() throws {
        // Only UI state reaches AppKit. Every other message stays in the test double.
        // No keychain, personal rooms or robot process.
        let app=NSApplication.shared
        let visible=ProcessInfo.processInfo.environment["IMAGES"] != nil
        app.setActivationPolicy(visible ? .accessory:.prohibited)
        if visible {app.finishLaunching()}
        #if TEST_LOCALE
        try check3D()
        #endif
        func processEvents(){
            guard visible else{return}
            while let event=app.nextEvent(matching:.any,until:.distantPast,inMode:.default,dequeue:true){app.sendEvent(event)}
            app.updateWindows()
        }
        let host=MonitorApp()
        let now=ProcessInfo.processInfo.systemUptime
        let consent=DriveApproval(prepare:true,presented:now-5,lastStatus:now-0.8)
        precondition(!consent.accepts(now-0.8) && consent.accepts(now+0.2))
        precondition(!consent.accepts(now+0.46))
        let expiring=DriveApproval(prepare:false,presented:now-29.9,lastStatus:now)
        precondition(!expiring.accepts(now+0.11))
        host.driveApproval=consent
        host.releaseDrive(disarm:true)
        precondition(host.driveApproval==nil && !host.driveArmed)
        precondition(DriveKey(rawValue:"forward")==nil && DriveKey(rawValue:"KeyX")==nil)
        func keyEvent(_ type:NSEvent.EventType,_ code:UInt16) -> NSEvent {
            NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[],timestamp:0,windowNumber:0,
                             context:nil,characters:"",charactersIgnoringModifiers:"",isARepeat:false,keyCode:code)!
        }
        let bindings:[String:(UInt16,String)]=[
            "KeyW":(13,"forward"),"ArrowUp":(126,"forward"),"KeyS":(1,"back"),"ArrowDown":(125,"back"),
            "KeyA":(0,"turnL"),"ArrowLeft":(123,"turnL"),"KeyD":(2,"turnR"),"ArrowRight":(124,"turnR"),
            "KeyQ":(12,"left"),"KeyE":(14,"right"),
            "Digit7":(26,"forwardL"),"Digit9":(25,"forwardR"),"Digit1":(18,"backL"),"Digit3":(20,"backR"),
            "Numpad7":(89,"forwardL"),"Numpad9":(92,"forwardR"),"Numpad1":(83,"backL"),"Numpad3":(85,"backR")
        ]
        precondition(DriveKey.allCases.count==bindings.count)
        for key in DriveKey.allCases {
            let (code,direction)=bindings[key.rawValue]!
            precondition(key.direction==direction && key.isPressed{$0==code})
            let hold=DriveHold(key.rawValue)!
            precondition(hold.direction==direction && hold.isPressed(readKey:{$0==code},leftHeld:{false}))
            precondition(!hold.isPressed(readKey:{_ in false},leftHeld:{true}))
            precondition(hold.endsHold(keyEvent(.keyUp,code)))
            precondition(!key.isPressed{_ in false})
            precondition(!key.isPressed{_ in true})
            precondition(key.endsHold(keyEvent(.keyUp,code)))
            precondition(!key.endsHold(keyEvent(.keyDown,code)))
        }
        precondition(DriveKey.up.endsHold(keyEvent(.keyDown,13)))
        precondition(!DriveKey.up.endsHold(keyEvent(.keyUp,13)))
        for name in ["turnL","turnR","mouse:forward","mouse:KeyA","mouse:back","walk:turnL","mouse:","keep"] {
            precondition(DriveHold(name)==nil)
        }
        for side in ["turnL","turnR"] {
            let hold=DriveHold("mouse:"+side)!
            precondition(hold.direction==side)
            precondition(hold.isPressed(readKey:{_ in false},leftHeld:{true}))
            precondition(!hold.isPressed(readKey:{_ in false},leftHeld:{false}))
            precondition(!hold.isPressed(readKey:{$0==DriveKey.a.code},leftHeld:{true}))
            precondition(hold.endsHold(keyEvent(.keyDown,13)))
            for kind:NSEvent.EventType in [.leftMouseUp,.leftMouseDown,.rightMouseDown,.otherMouseDown] {
                let event=NSEvent.mouseEvent(with:kind,location:.zero,modifierFlags:[],timestamp:0,
                    windowNumber:0,context:nil,eventNumber:1,clickCount:1,pressure:0)!
                precondition(hold.endsHold(event))
            }
        }
        print("Native mouse holds and release passed")
        let accept=NSButton()
        let safety=SafetyCheck("Test",accept:accept)
        precondition(!accept.isEnabled)
        safety.performClick(nil)
        precondition(accept.isEnabled && safety.state == .on)
        safety.performClick(nil)
        precondition(!accept.isEnabled)
        let catalogue=ManualCommand.load(URL(fileURLWithPath:"commands.json"))
        precondition(catalogue.count==62 && catalogue["drive"]?.advanced==true)
        precondition(catalogue["stopmove"]?.api=="StopMove")
        precondition(catalogue["flip"]?.gate=="dynamic")
        let config=WKWebViewConfiguration()
        config.websiteDataStore=WKWebsiteDataStore.nonPersistent()
        let dummy=Offline()
        dummy.host=host
        config.userContentController.add(dummy,name:"go2")
        let frame=NSRect(x:0,y:0,width:1250,height:716)
        host.window=TestWindow(contentRect:frame,styleMask:[.titled,.miniaturizable,.resizable,.closable],backing:.buffered,defer:false)
        host.window.appearance=NSAppearance(named:.aqua)
        host.window.title="Orma"
        host.configureUI(config)
        host.web=WKWebView(frame:frame,configuration:config)
        host.window.contentView=host.web
        let capture=ProcessInfo.processInfo.environment["IMAGES"] != nil
        if capture {
            let width=Int(ProcessInfo.processInfo.environment["WIDTH"] ?? "") ?? 1487
            let height=Int(ProcessInfo.processInfo.environment["HEIGHT"] ?? "") ?? 1058
            host.window.setFrame(NSRect(x:0,y:0,width:width,height:height),display:true)
            host.window.center()
            print("Test window",host.window.frame.size)
            host.window.makeKeyAndOrderFront(nil)
            host.window.orderFrontRegardless()
            processEvents()
        }
        host.window.layoutIfNeeded()
        precondition(host.sections?.segmentCount==3)
        func snapshot(_ name:String) throws {
            guard let dir=ProcessInfo.processInfo.environment["IMAGES"] else{return}
            for _ in 0..<(name=="03-lidar" ? 41:14) {
                processEvents()
                RunLoop.current.run(until:Date().addingTimeInterval(0.032))
            }
            #if CAPTURE
            guard let shot=CGWindowListCreateImage(.null,.optionIncludingWindow,CGWindowID(host.window.windowNumber),[.boundsIgnoreFraming,.nominalResolution]) else {throw NSError(domain:"Snapshot",code:1)}
            let data=NSBitmapImageRep(cgImage:shot).representation(using:.png,properties:[:])!
            try data.write(to:URL(fileURLWithPath:dir).appendingPathComponent(name+".png"))
            #endif
        }
        let file=URL(fileURLWithPath:"ui/index.html").standardizedFileURL
        host.web.loadFileURL(file,allowingReadAccessTo:file.deletingLastPathComponent())
        func check(_ expression:String)throws{
            let deadline=Date().addingTimeInterval(12)
            var passed=false,waiting=false
            while !passed && deadline.timeIntervalSinceNow>0 {
                processEvents()
                if !waiting {
                    waiting=true
                    host.web.evaluateJavaScript(expression){ value,_ in
                        passed=value as? Bool==true;waiting=false
                    }
                }
                RunLoop.current.run(until:Date().addingTimeInterval(0.03))
            }
            if !passed{throw NSError(domain:"WebKit",code:1,userInfo:[NSLocalizedDescriptionKey:expression])}
        }
        try check("typeof window.receive==='function' && document.getElementById('up').disabled")
        try check("window.OrmaMac && getComputedStyle(document.getElementById('toolbar')).display==='none'")
        try check("document.querySelector('#view canvas')!==null && document.getElementById('noGraphic').hidden")
        // WebKit can pause CSS transitions with this test window in the background.
        // Capture the settled control states, as in the reduced-motion UI tests.
        if capture {
            host.web.evaluateJavaScript("const still=document.createElement('style');still.textContent='*,*::after,*::before{transition:none!important}';document.head.append(still)")
        }
        try snapshot("01-start")
        host.web.evaluateJavaScript("document.getElementById('exploreCommands').click()")
        try check("document.getElementById('poseTitle').textContent==='Sit' && document.getElementById('poseFigure').naturalWidth>0 && document.querySelector('[data-command=sit]').disabled")
        try snapshot("14-explore")
        host.web.evaluateJavaScript("document.getElementById('manualBack').click()")
        try check("!document.getElementById('robotPage').hidden")
        host.settings()
        try check("!document.getElementById('settings').hidden")
        try snapshot("08-settings")
        host.settings()
        try check("document.getElementById('settings').hidden")
        host.navigate("search")
        try check("document.activeElement.id==='findCommand' && document.querySelectorAll('#categories button').length===8")
        try check("document.querySelector('[data-group=All]').getAttribute('aria-pressed')==='true'")
        host.sections?.selectedSegment=1
        host.selectPage(host.sections!)
        try check("!document.getElementById('roomsPage').hidden && document.querySelectorAll('#stops button').length===4")
        try snapshot("04-rooms")
        host.web.evaluateJavaScript("document.getElementById('openRelief').click()")
        try check("document.getElementById('relief').open && document.querySelector('#reliefView canvas')!==null && document.getElementById('reliefError').hidden")
        try snapshot("22-floorplan-3d")
        if capture {
            host.web.evaluateJavaScript("const pos3d=document.getElementById('reliefStep');pos3d.value=Number(pos3d.max)*.36;pos3d.dispatchEvent(new Event('input'));document.getElementById('followModel').click()")
            try snapshot("23-follow")
        }
        host.web.evaluateJavaScript("document.getElementById('reliefClose').click()")
        try check("!document.getElementById('relief').open && !document.querySelector('#reliefView canvas')")
        #if TEST_LOCALE
        host.web.evaluateJavaScript("document.getElementById('scenes3d').click()")
        try check("document.getElementById('archive3d').open && !document.getElementById('empty3d').hidden")
        try snapshot("24-library")
        host.web.evaluateJavaScript("document.getElementById('demo3d').click()")
        try check("document.querySelector('#scenePreview canvas')!==null && !document.getElementById('viewTrack').hidden && document.getElementById('cameraCount').textContent==='11 / 21'")
        try snapshot("11-kitchen")
        if capture {
            host.web.evaluateJavaScript("document.getElementById('sceneSidebar').click()")
            try snapshot("25-details")
        }
        host.web.evaluateJavaScript("document.getElementById('showCloud3d').click()")
        try check("document.getElementById('showCloud3d').getAttribute('aria-pressed')==='true' && !document.getElementById('viewTrack').hidden && document.getElementById('generate3d').hidden")
        host.web.evaluateJavaScript("document.getElementById('close3d').click()")
        try check("!document.getElementById('archive3d').open && !document.querySelector('#scenePreview canvas')")
        #endif
        host.web.evaluateJavaScript("document.getElementById('choose').click()")
        try check("!document.getElementById('library').hidden")
        try snapshot("05-open-floorplan")
        precondition(host.currentPage=="rooms" && host.sections?.selectedSegment==1)
        host.navigate("service")
        try check("!document.getElementById('servicePage').hidden")
        try snapshot("06-simulation")
        host.web.evaluateJavaScript("document.getElementById('quickStop').click();document.getElementById('options').click()")
        try check("!document.getElementById('optionsPanel').hidden && document.getElementById('stopAtEach').checked")
        try snapshot("12-options")
        host.web.evaluateJavaScript("document.getElementById('stopAtEach').click();document.querySelector('#optionsPanel .panelClose').click()")
        try check("document.getElementById('optionsPanel').hidden && !document.getElementById('quickStop').checked")
        if capture {
            host.web.evaluateJavaScript("for(let key of ['run','events'])document.getElementById(key).click();document.querySelector('[data-event=guest]').click()")
            try check("document.getElementById('simState').textContent==='Guest nearby'")
            try snapshot("07-events")
            host.web.evaluateJavaScript("document.getElementById('resetSim').click()")
        }
        host.navigate("robot")
        host.relay(["kind":"connected"])
        host.pending["status"]=["kind":"status","posture":"down","canUp":true,"soc":72,"busy":false,"locked":false]
        host.flush()
        try check("!document.getElementById('up').disabled && document.getElementById('down').disabled")
        precondition(host.sessionMode=="connected")
        host.pending["status"]=["kind":"status","posture":"up","canDown":true,"soc":69,"voltage":27.7,"motor":32,"busy":false,"locked":false,"commands":["down","sit"]]
        host.flush()
        try check("document.getElementById('stance').textContent==='Standing'")
        try snapshot("09-robot-commands")
        if capture {
            host.web.evaluateJavaScript("document.getElementById('showStats').click()")
            try snapshot("state")
            let example="""
            document.getElementById('showLidar').click()
            let n=8300,a=new Int16Array(n*3)
            for(let i=0;i<n;++i){const r=i%149,t=i*.31;a[i*3]=r*16*Math.cos(t);a[i*3+1]=r*16*Math.sin(t);a[i*3+2]=r>122?(i*164%1680)-330:-350}
            receive({kind:'cloud',n,centre:[0,0,.35],xyz:btoa(String.fromCharCode(...new Uint8Array(a.buffer)))})
            receive({kind:'pose',value:[0,0,.31,0,0,0,1]})
            receive({kind:'health',cloud_frequency:14.88,error_state:7,stage:1,source:'compressed',hz:7.4,rx:{state:25,text:160,binary:1,decoded:1,valid:1,grid:1}})
            document.getElementById('infoLidar').click()
            """
            host.web.evaluateJavaScript(example)
            try check("document.getElementById('cloudTitle').textContent==='3D LiDAR'")
            try check("!document.getElementById('panelLidar').hidden")
            try snapshot("03-lidar")
            host.navigate("robot")
        }
        host.relay(["kind":"closed"])
        host.navigate("manual")
        try check("!document.getElementById('manualPage').hidden && document.getElementById('halt').disabled")
        host.relay(["kind":"connected"])
        try snapshot("10-commands")
        try check("!document.getElementById('guideDesk').hidden && document.querySelectorAll('[data-dir]').length===10")
        host.web.evaluateJavaScript("document.getElementById('guideOptions').click();document.querySelector('[data-group=Posture]').click();document.getElementById('inspect').click()")
        try check("!document.getElementById('workspace').hidden && !document.getElementById('inspector').hidden")
        host.pending["status"]=["kind":"status","posture":"up","commands":["down","sit"],"soc":74,"busy":false,"locked":false,"temps":Array(repeating:32,count:12)]
        host.pending["sport"]=["kind":"sport","mode":0,"error_code":100,"velocity":[0.0,0.0,0.0]]
        host.flush()
        try check("document.getElementById('sportName').textContent==='Free Walk' && !document.querySelector('[data-command=sit]').disabled && document.getElementById('temp1').textContent==='32 °C'")
        try snapshot("posture")
        if capture {
            host.web.evaluateJavaScript("document.getElementById('manualBack').click()")
            try check("!document.getElementById('guideDesk').hidden")
            try snapshot("guida")
            host.web.evaluateJavaScript("""
            document.getElementById('guideOptions').click()
            window.mockTimer=setInterval(()=>{
              receive({kind:'alive'})
              const avoiding=document.getElementById('commandGroup').value==='Drive'
              receive({kind:'status',soc:74,posture:'up',commands:['free',avoiding?'freeavoidOff':'freeavoid','stairs','slow','fast','avoid','speed','down','sit','balance','hello','stretch','happy','bow','heart','dance1','dance2','pose','remote','autoread','autoon','autooff','getstate']})
              receive({kind:'sport',mode:0,error_code:avoiding?2007:100,velocity:[0,0,0]})
            },120)
            """)
            try check("document.querySelector('[data-gait=freeavoid]')?.getAttribute('aria-checked')==='true'")
            try snapshot("13-gaits")
            for (group,key,name) in [("Gestures","hello","15-gestures"),("Posture","sit","16-posture"),("Stance","noseUp","17-stance"),("Gaits","stairs","18-gait"),("Options","autoon","19-options"),("Advanced","jump","20-advanced"),("Gestures","stretch","21-stretch")] {
                host.web.evaluateJavaScript("document.querySelector('[data-group=\(group)]').click();document.querySelector('[data-preview=\(key)]').click()")
                try check("document.querySelector('[data-preview=\(key)]')?.getAttribute('aria-pressed')==='true' && document.getElementById('poseFigure').naturalWidth>0")
                if group=="Gestures" || group=="Posture" {
                    try check("document.getElementById('motionProgress').value>document.getElementById('motionProgress').max*0.42 && !document.getElementById('motionCanvas').hidden")
                    if group=="Posture" {
                        try check("document.getElementById('motionBar').dataset.state==='ended' && !document.getElementById('motionRun').disabled")
                    } else {
                        host.web.evaluateJavaScript("if(document.getElementById('motionBar').dataset.state==='playing')document.getElementById('motionPlay').click()")
                    }
                }
                try snapshot(name)
            }
            host.web.evaluateJavaScript("clearInterval(window.mockTimer);document.getElementById('manualBack').click()")
        }
        host.relay(["kind":"action","result":"sending"])
        host.relay(["kind":"closed"])
        try check("document.getElementById('up').disabled && document.getElementById('alert').textContent.includes('Posture unconfirmed')")
        try check("document.getElementById('halt').disabled && document.getElementById('temp1').textContent==='—'")
        precondition(dummy.sent.isEmpty)
        host.navigate("rooms")
        try check("!document.getElementById('roomsPage').hidden")
        host.web.evaluateJavaScript("document.getElementById('empty').click()")
        try check("document.getElementById('stops').children.length===0")
        precondition(host.window.isDocumentEdited)
        host.relay(["kind":"closeRequest"])
        try check("document.getElementById('discard').open")
        host.web.evaluateJavaScript("document.querySelector('#discard [value=cancel]').click()")
        try check("!document.getElementById('discard').open")
        precondition(dummy.sent.isEmpty)
        host.relay(["kind":"closeRequest"])
        try check("document.getElementById('discard').open")
        host.web.evaluateJavaScript("document.querySelector('#discard [value=drop]').click()")
        RunLoop.current.run(until:Date().addingTimeInterval(0.25))
        precondition(dummy.sent==["closeApproved"])
        print("Local WebKit, simulated telemetry and disconnect passed")
    }
}
