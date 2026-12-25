import AppKit
import UniformTypeIdentifiers

// The web view never receives a path or a raw video frame from the archive.
// It can request a bounded preview only by scan ID. Nothing here goes to MCP.
enum ScanFiles {
    static let maxSplats = 450_000
    #if TEST_LOCALE
    static let userHome=FileManager.default.temporaryDirectory.appendingPathComponent("OrmaTest-"+UUID().uuidString,isDirectory:true)
    static let home=userHome.appendingPathComponent("Library/Application Support/Orma/Scans3D",isDirectory:true)
    #else
    static let userHome=URL(fileURLWithPath:NSHomeDirectory(),isDirectory:true)
    static let home = RoomStore.folder.deletingLastPathComponent().appendingPathComponent("Scans3D",isDirectory:true)
    #endif
    static func valid(_ id:String)->Bool {
        id.utf8.count==32 && id.utf8.allSatisfy{(48...57).contains($0) || (97...102).contains($0)}
    }
    static func folder(_ id:String,at root:URL=home)->URL? {
        guard valid(id) else{return nil}
        let url=root.appendingPathComponent(id,isDirectory:true)
        for dir in [root,url] {
            guard let m=try? dir.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey]),
                  m.isDirectory==true,m.isSymbolicLink==false else{return nil}
        }
        return url
    }
    static func size(_ file:URL,limit:Int)->Int? {
        guard let meta=try? file.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey]),
              meta.isRegularFile==true,meta.isSymbolicLink==false,
              let n=meta.fileSize,n>0,n<=limit else{return nil}
        return n
    }
    static func read(_ file:URL,limit:Int)->Data? {
        guard let n=size(file,limit:limit),let bytes=try? Data(contentsOf:file),bytes.count==n else{return nil}
        return bytes
    }
    static func json(_ file:URL)->[String:Any]? {
        guard let bytes=read(file,limit:32768) else{return nil}
        return try? JSONSerialization.jsonObject(with:bytes) as? [String:Any]
    }
    static func sanitize(_ value:[String:Any])->[String:Any] {
        var summary=[String:Any]()
        for key in ["points","frames","clouds","poses","imu","elapsed","blurred","dropped","duplicates","bytes","createdAt","splats","registered","synced","syncMs","voxelMm","percent","colored","calibrated","aligned",
                    "weakLinks","lowLight","quick","selected","pairs","retry","reprojection","seeds","steps","iteration","refine","resolution"] {
            if let n=value[key] as? NSNumber, n.doubleValue.isFinite, n.doubleValue>=0 {summary[key]=n}
        }
        let tokens=[
          "code":["ok","storage","interrupted","limit","stale","estimated","visual","fewFrames","poses","baseline","noMatch","noColmap","noBrush","trainingFailed","calibration","space","invalid","empty","busy","failed","cancel","install"],
          "stage":["cloud","alignment","matching","color","training","done","error"],
          "state":["recording","saving","ready","error"]
        ]
        for (key,allowed) in tokens {
            if let word=value[key] as? String,allowed.contains(word){summary[key]=word}
        }
        return summary
    }
    static func cameraProfile(_ url:URL)->[String:Any]? {
        let keys=["version","width","height","fx","fy","cx","cy","videoOffsetMs","rmsPx"]
        guard let data=json(url),data["version"] as? Int==1,
              keys.allSatisfy({data[$0] is NSNumber}),
              let q=data["cameraToBody"] as? [Double],q.count==4,
              let center=data["centerInBody"] as? [Double],center.count==3,
              let lens=data["distortion"] as? [Double],lens.count==5,
              let rms=data["rmsPx"] as? Double,(0...2).contains(rms),
              let offset=data["videoOffsetMs"] as? Double,abs(offset)<=500,
              abs(q.reduce(0.0){$0+$1*$1}-1)<0.002 else{return nil}
        return data.filter{keys.contains($0.key)||["cameraToBody","centerInBody","distortion"].contains($0.key)}
    }
    static func cameras(_ dir:URL,forSplat:Bool)->[[Double]] {
        guard forSplat || json(dir.appendingPathComponent("reconstruction.json"))?["aligned"] as? Bool==true,
              let data=read(dir.appendingPathComponent("views.json"),limit:98304),
              let poses=try? JSONDecoder().decode([[Double]].self,from:data),
              poses.count<=300,poses.allSatisfy({p in
                guard [8,12].contains(p.count),p.allSatisfy({$0.isFinite && abs($0)<1e6}),p[7]>1,p[7]<179 else{return false}
                if p.count==12 && !(p[8]>0 && p[9]>0 && (0...1).contains(p[10]) && (0...1).contains(p[11])) {return false}
                let length=p[3...6].reduce(0.0){$0+$1*$1}
                return abs(length-1)<0.02
              }) else{return []}
        return poses
    }
    static func list(at root:URL=home)->[[String:Any]] {
        let ids=(try? FileManager.default.contentsOfDirectory(atPath:root.path)) ?? []
        return ids.compactMap{ id -> [String:Any]? in
            guard let dir=folder(id,at:root),let manifest=json(dir.appendingPathComponent("manifest.json")),
                  manifest["id"] as? String==id,manifest["version"] as? Int==1 else{return nil}
            var item=sanitize(manifest)
            item["id"]=id
            let result=json(dir.appendingPathComponent("reconstruction.json"))
            item["result"]=sanitize(result ?? [:])
            item["profile"]=size(dir.appendingPathComponent("calibration.json"),limit:32768) != nil
            item["cloud"]=(size(dir.appendingPathComponent("preview.bin"),limit:60000*16) ?? 1)%16==0
            item["splat"]=(size(dir.appendingPathComponent("preview.splat"),limit:maxSplats*32) ?? 1)%32==0
            return item
        }.sorted{($0["createdAt"] as? Double ?? 0)>($1["createdAt"] as? Double ?? 0)}
    }
}

extension MonitorApp {
    var projectWork:URL {
        #if TEST_LOCALE
        return URL(fileURLWithPath:"../..",isDirectory:true).standardizedFileURL
        #else
        var base=Bundle.main.bundleURL
        for _ in 0..<4 {base.deleteLastPathComponent()}
        return base.appendingPathComponent("work")
        #endif
    }
    func listScans(){
        rooms.async {
            let scans=ScanFiles.list()
            DispatchQueue.main.async{self.relay(["kind":"scans3d","items":scans,"job":self.jobID,"direct":self.readingLidar])}
        }
    }
    func endCapture(){
        guard capturing else{return}
        capturing=false
        if capturePending {capturePending=false;return}
        savingCapture=true
        try? pipe?.write(contentsOf:Data("end3d\n".utf8))
    }
    func captureConsent(){
        guard currentPage=="manual",sessionMode=="connected",worker != nil,!stopping,!gotEnd,
              !driveArmed,!driving,!capturing,!savingCapture,foreground,!modal,window.attachedSheet==nil else{
            relay(["kind":"capture3d","state":"error","code":"stale"]);return
        }
        let ticket=token
        capturing=true;capturePending=true
        let a=NSAlert()
        a.messageText="Save photos and 3D readings?"
        a.informativeText="Orma saves front camera frames, LiDAR points, position and orientation on this Mac. Photos may include private details. Avoid capturing people. The microphone stays off. Move scans to Trash from Rooms → 3D scenes.\n\n2D mapping continues if you skip photos."
        a.addButton(withTitle:"2D map only")
        a.addButton(withTitle:"Capture in 3D")
        a.beginSheetModal(for:window){[weak self] choice in
            guard let self, self.token==ticket,self.capturing,self.capturePending else{return}
            self.capturePending=false
            if choice == .alertSecondButtonReturn,self.currentPage=="manual",self.sessionMode=="connected",
               self.documentState.dropFirst(2).first=="1",!self.stopping,!self.gotEnd,!self.driving,!self.driveArmed,
               NSApp.isActive,let channel=self.pipe {
                do {
                    try channel.write(contentsOf:Data("capture3d \(Date().timeIntervalSince1970)\n".utf8))
                    return
                }catch{}
            }
            self.capturing=false
            self.relay(["kind":"capture3d","state":"error","code":choice == .alertSecondButtonReturn ? "stale":"cancel"])
        }
    }
    var syntheticScene:URL {
        #if TEST_LOCALE
        return URL(fileURLWithPath:"Kitchen3D",isDirectory:true).standardizedFileURL
        #else
        return resources.appendingPathComponent("Kitchen3D",isDirectory:true)
        #endif
    }
    func scanAction(_ action:String){
        if action=="scan3d:liveProfile" {
            guard sessionMode=="off",worker==nil,processor==nil,window.attachedSheet==nil,!modal else{return}
            if liveProfile != nil {liveProfile=nil;relay(["kind":"liveProfile","active":false]);return}
            let panel=NSOpenPanel()
            panel.allowedContentTypes=[.json];panel.allowsMultipleSelection=false
            panel.message="This camera and LiDAR profile only affects the current RGB preview. Import it into an individual scan for the final reconstruction."
            panel.beginSheetModal(for:window){[weak self] result in
                guard let self,result == .OK,let url=panel.url else{return}
                guard let data=ScanFiles.cameraProfile(url) else{
                    self.notice("Invalid profile","Check calibration parameters.");return
                }
                self.liveProfile=data;self.relay(["kind":"liveProfile","active":true])
            }
            return
        }
        if action=="scan3d:start"{captureConsent();return}
        if action=="scan3d:end"{endCapture();return}
        guard sessionMode=="off",worker==nil,!checking,!capturing,currentPage=="rooms",modal else{
            if action=="scan3d:list" {relay(["kind":"scans3d","items":[],"wait":true])}
            return
        }
        if action=="scan3d:list"{listScans();return}
        let parts=action.components(separatedBy:":")
        guard parts.count==3 else{return}
        let id=parts[2]
        let dir:URL
        if id=="example" {
            guard ["cloud","splat"].contains(parts[1]),processor==nil else{return}
            dir=syntheticScene
        }else if let local=ScanFiles.folder(id){dir=local}
        else{return}
        guard window.attachedSheet==nil else{return}
        switch parts[1] {
        case "cloud","splat":
            let splat=parts[1]=="splat", stride=splat ? 32:16
            let file=dir.appendingPathComponent(splat ? "preview.splat":"preview.bin")
            rooms.async{ [weak self] in
                let poses=ScanFiles.cameras(dir,forSplat:splat)
                let data=ScanFiles.read(file,limit:(splat ? ScanFiles.maxSplats:60000)*stride)
                let payload=(data?.count ?? 0)%stride==0 ? data?.base64EncodedString() ?? "":""
                let bytes=(data?.count ?? 0)/stride*24
                let coeffs=splat && !payload.isEmpty ? ScanFiles.read(dir.appendingPathComponent("preview.sh"),limit:bytes):nil
                let sh=coeffs?.count==bytes ? coeffs?.base64EncodedString() ?? "":""
                let demoStats=id=="example" ? ScanFiles.sanitize(ScanFiles.json(dir.appendingPathComponent("reconstruction.json")) ?? [:]):[:]
                DispatchQueue.main.async{[weak self] in
                    guard let self,self.currentPage=="rooms",self.modal,self.sessionMode=="off" else{return}
                    self.relay(["kind":"view3d","id":id,"mode":parts[1],"data":payload,"sh":sh,"views":poses,"demoStats":demoStats])
                }
            }
        case "generate","generateQuick","direct":
            guard processor==nil else{return}
            reconstruct(id,direct:parts[1]=="direct",quick:parts[1]=="generateQuick")
        case "cancel":
            if jobID==id,let active=processor,active.isRunning {active.terminate()}
        case "folder":NSWorkspace.shared.open(dir)
        case "exportCloud","exportSplat":
            let name=parts[1]=="exportSplat" ? "gaussian.ply":"cloud.ply"
            let source=dir.appendingPathComponent(name)
            guard ScanFiles.size(source,limit:1_000_000_000) != nil else{return}
            let save=NSSavePanel()
            save.nameFieldStringValue=name
            save.beginSheetModal(for:window){[weak self] result in
                guard let self,result == .OK,let dest=save.url else{return}
                self.rooms.async{
                    do {
                        guard let data=ScanFiles.read(source,limit:1_000_000_000) else{throw CocoaError(.fileReadUnknown)}
                        try data.write(to:dest,options:.atomic)
                    } catch {DispatchQueue.main.async{self.notice("Export failed","Check free space and destination.")}}
                }
            }
        case "automatic":
            guard processor==nil else{return}
            let url=dir.appendingPathComponent("calibration.json")
            guard ScanFiles.size(url,limit:32768) != nil else{return}
            do {
                try FileManager.default.moveItem(at:url,to:dir.appendingPathComponent("profile-"+UUID().uuidString+".json"))
                listScans()
            } catch {notice("Profile unchanged","Check scan permissions.")}
        case "profile":
            guard processor==nil else{return}
            let panel=NSOpenPanel()
            panel.allowedContentTypes=[.json];panel.allowsMultipleSelection=false
            panel.message="Select the measured profile for this camera and LiDAR. Rebuild the scene to apply it."
            panel.beginSheetModal(for:window){[weak self] result in
                guard let self,result == .OK,let file=panel.url else{return}
                guard let profile=ScanFiles.cameraProfile(file),
                      let bytes=try? JSONSerialization.data(withJSONObject:profile),
                      (try? bytes.write(to:dir.appendingPathComponent("calibration.json"),options:.atomic)) != nil
                else{self.notice("Invalid profile","Check calibration file format.");return}
                self.listScans()
            }
        case "trash":
            guard processor==nil else{return}
            let alert=NSAlert()
            alert.messageText="Move this scan to Trash?"
            alert.informativeText="This includes photos, readings and reconstructions from this scan. Saved 2D plans remain in Rooms."
            alert.addButton(withTitle:"Cancel")
            alert.addButton(withTitle:"Move to Trash").hasDestructiveAction=true
            alert.beginSheetModal(for:window){[weak self] answer in
                guard let self,answer == .alertSecondButtonReturn, let current=ScanFiles.folder(id),self.processor==nil else{return}
                do{try FileManager.default.trashItem(at:current,resultingItemURL:nil);self.listScans()}
                catch{self.notice("Trash unavailable","The scan remains on your Mac.")}
            }
        default:break
        }
    }
    func reconstruct(_ id:String,direct:Bool=false,quick:Bool=false){
        let task=Process(), out=Pipe()
        task.executableURL=projectWork.appendingPathComponent("dimos/.venv/bin/python")
        #if TEST_LOCALE
        let script=URL(fileURLWithPath:"reconstruction.py").standardizedFileURL
        #else
        let script=resources.appendingPathComponent("dimos/panel/reconstruction.py")
        #endif
        let brush=projectWork.appendingPathComponent("tools3d/brush-app-aarch64-apple-darwin/brush_app")
        task.arguments=["-I","-B",script.path,id]+(direct ? ["--survey"]:["--brush",brush.path])
        if quick && !direct {task.arguments?.append("--quick")}
        task.currentDirectoryURL=script.deletingLastPathComponent()
        task.environment=["HOME":ScanFiles.userHome.path,"PATH":"/usr/bin:/bin:/usr/sbin:/sbin","LANG":"en_US.UTF-8","OMP_NUM_THREADS":"4","OPENBLAS_NUM_THREADS":"1"]
        task.standardInput=FileHandle.nullDevice;task.standardOutput=out;task.standardError=FileHandle.nullDevice
        task.qualityOfService = .utility
        do{try task.run()}catch{
            relay(["kind":direct ? "direct3d":"reconstruction","id":id,"stage":"error","code":"install"]);return
        }
        jobID=id;processor=task;readingLidar=direct
        let reader=out.fileHandleForReading
        DispatchQueue.global(qos:.utility).async{[weak self] in
            var buffer=Data(),last=[String:Any]()
            while true {
                let chunk=reader.availableData
                if chunk.isEmpty {break}
                buffer.append(chunk)
                if direct {
                    if buffer.count>3800000 {if task.isRunning{task.terminate()};break}
                    continue
                }
                if buffer.count>65536 {if task.isRunning{task.terminate()};break}
                while let pos=buffer.firstIndex(of:10){
                    let line=Data(buffer[..<pos]);buffer.removeSubrange(...pos)
                    guard let obj=try? JSONSerialization.jsonObject(with:line) as? [String:Any],
                          obj["kind"] as? String=="reconstruction" else{continue}
                    var msg=ScanFiles.sanitize(obj)
                    msg["kind"]="reconstruction";msg["id"]=id
                    if ["done","error"].contains(msg["stage"] as? String ?? ""){last=msg;continue}
                    let progress=msg
                    DispatchQueue.main.async{[weak self] in self?.relay(progress)}
                }
            }
            try? reader.close();task.waitUntilExit()
            if direct {
                // This private, bounded pipe never reaches the status or agent channels.
                let ok=task.terminationStatus==0 && (28...3800000).contains(buffer.count) && buffer.count%4==0
                let data=ok ? buffer.base64EncodedString():""
                let code:String
                if ok {code="ok"}
                else if task.terminationReason == .uncaughtSignal || task.terminationStatus==130 {code="cancel"}
                else if task.terminationStatus==75 {code="busy"}
                else {code="invalid"}
                DispatchQueue.main.async{[weak self] in
                    guard let self,self.processor===task else{return}
                    self.processor=nil;self.jobID="";self.readingLidar=false
                    guard self.sessionMode=="off",self.currentPage=="rooms",self.modal else{
                        self.relay(["kind":"direct3d","id":id,"code":"cancel"]);return
                    }
                    self.relay(["kind":"direct3d","id":id,"data":data,"code":code])
                }
                return
            }
            let final:[String:Any] = last.isEmpty ? ["kind":"reconstruction","id":id,"stage":"error","code":(task.terminationReason == .uncaughtSignal || task.terminationStatus==130) ? "cancel":"failed"]:last
            DispatchQueue.main.async{[weak self] in
                guard let self,self.processor===task else{return}
                self.processor=nil;self.jobID=""
                self.relay(final)
                if self.modal && self.currentPage=="rooms"{self.listScans()}
            }
        }
    }
}
