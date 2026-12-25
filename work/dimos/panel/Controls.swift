import AppKit
import Vision
import Carbon.HIToolbox

enum DriveKey:String,CaseIterable {
    case w="KeyW", s="KeyS", a="KeyA", d="KeyD", q="KeyQ", e="KeyE"
    case seven="Digit7", nine="Digit9", one="Digit1", three="Digit3"
    case pad7="Numpad7", pad9="Numpad9", pad1="Numpad1", pad3="Numpad3"
    case up="ArrowUp", down="ArrowDown", left="ArrowLeft", right="ArrowRight"
    var code:CGKeyCode {
        switch self {
        case .seven:return CGKeyCode(kVK_ANSI_7)
        case .nine:return CGKeyCode(kVK_ANSI_9)
        case .one:return CGKeyCode(kVK_ANSI_1)
        case .three:return CGKeyCode(kVK_ANSI_3)
        case .pad7:return CGKeyCode(kVK_ANSI_Keypad7)
        case .pad9:return CGKeyCode(kVK_ANSI_Keypad9)
        case .pad1:return CGKeyCode(kVK_ANSI_Keypad1)
        case .pad3:return CGKeyCode(kVK_ANSI_Keypad3)
        case .w:return CGKeyCode(kVK_ANSI_W)
        case .s:return CGKeyCode(kVK_ANSI_S)
        case .a:return CGKeyCode(kVK_ANSI_A)
        case .d:return CGKeyCode(kVK_ANSI_D)
        case .q:return CGKeyCode(kVK_ANSI_Q)
        case .e:return CGKeyCode(kVK_ANSI_E)
        case .up:return CGKeyCode(kVK_UpArrow)
        case .down:return CGKeyCode(kVK_DownArrow)
        case .left:return CGKeyCode(kVK_LeftArrow)
        case .right:return CGKeyCode(kVK_RightArrow)
        }
    }
    var direction:String {
        switch self {
        case .seven,.pad7:return "forwardL"
        case .nine,.pad9:return "forwardR"
        case .one,.pad1:return "backL"
        case .three,.pad3:return "backR"
        case .w,.up:return "forward"
        case .s,.down:return "back"
        case .a,.left:return "turnL"
        case .d,.right:return "turnR"
        case .q:return "left"
        case .e:return "right"
        }
    }
    func isPressed(_ read:(CGKeyCode)->Bool = {CGEventSource.keyState(.hidSystemState,key:$0)}) -> Bool {
        read(code) && !Self.allCases.contains(where:{ $0 != self && read($0.code) })
    }
    func endsHold(_ event:NSEvent) -> Bool {
        switch event.type {
        case .keyUp:return event.keyCode==code
        case .keyDown:return event.keyCode != code
        case .flagsChanged:return !event.modifierFlags.intersection([.command,.control,.option,.shift]).isEmpty
        default:return false
        }
    }
}

// A continuous hold needs both the WebKit heartbeat and a matching native
// input. A plain click, including a plain "turnL", never gets this privilege.
enum DriveHold {
    case keyboard(DriveKey), mouseLeft, mouseRight
    init?(_ name:String) {
        switch name {
        case "mouse:turnL":self = .mouseLeft
        case "mouse:turnR":self = .mouseRight
        default:
            guard let key=DriveKey(rawValue:name) else{return nil}
            self = .keyboard(key)
        }
    }
    var direction:String {
        switch self {
        case .keyboard(let key):return key.direction
        case .mouseLeft:return "turnL"
        case .mouseRight:return "turnR"
        }
    }
    func isPressed(readKey:(CGKeyCode)->Bool = {CGEventSource.keyState(.hidSystemState,key:$0)},
                   leftHeld:()->Bool = {CGEventSource.buttonState(.hidSystemState,button:.left) && NSEvent.pressedMouseButtons==1}) -> Bool {
        if case .keyboard(let key)=self {return key.isPressed(readKey)}
        return leftHeld() && !DriveKey.allCases.contains(where:{readKey($0.code)})
    }
    func endsHold(_ event:NSEvent) -> Bool {
        if case .keyboard(let key)=self {return key.endsHold(event)}
        switch event.type {
        case .leftMouseUp,.leftMouseDown,.rightMouseDown,.otherMouseDown,.keyDown,.flagsChanged:return true
        default:return false
        }
    }
}

struct Room: Codable {
    let v:Int, name:String, grid:String, base:Int, stops:[Int], zones:[Int], demo:Bool
    var scan3D:String?=nil
    var refined:Bool?=nil
    func valid() -> Bool {
        if let id=scan3D, v != 2 || !ScanFiles.valid(id){return false}
        let n=v==2 ? 480*480:160*160
        return (v==1 || (v==2 && !demo)) && !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && name.count<=48 &&
            !name.unicodeScalars.contains(where: {CharacterSet.controlCharacters.contains($0)}) &&
            (refined != true || v==2) &&
            grid.utf8.count==n && grid.utf8.allSatisfy{(48...(refined==true ? 52:50)).contains($0)} &&
            stops.count<=16 && zones.count<=32 && ([base]+stops+zones).allSatisfy{(0..<n).contains($0)}
    }
}
enum RoomStore {
    static let folder=FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("Orma/Rooms",isDirectory:true)
    static func read(_ dir:URL=folder) -> [[String:Any]] {
        let files=(try? FileManager.default.contentsOfDirectory(at:dir,includingPropertiesForKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])) ?? []
        return files.filter{$0.pathExtension=="json"}.sorted{$0.lastPathComponent>$1.lastPathComponent}.compactMap{ file in
            guard let meta=try? file.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey]),
                meta.isRegularFile==true,meta.isSymbolicLink==false,(meta.fileSize ?? Int.max)<240000,
                let bytes=try? Data(contentsOf:file),let room=try? JSONDecoder().decode(Room.self,from:bytes),room.valid(),
                let obj=try? JSONSerialization.jsonObject(with:bytes) as? [String:Any] else{return nil}
            return ["id":file.lastPathComponent,"room":obj]
        }
    }
    static func save(_ payload:String,at dir:URL=folder) -> String? {
        guard payload.utf8.count<240000,let data=payload.data(using:.utf8),
              let room=try? JSONDecoder().decode(Room.self,from:data),room.valid() else{return nil}
        do {
            try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            let name="\(Int(Date().timeIntervalSince1970*1000))-\(UUID().uuidString).json"
            let path=dir.appendingPathComponent(name)
            try JSONEncoder().encode(room).write(to:path,options:.atomic)
            try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:path.path)
            return name
        } catch {return nil}
    }
}
extension MonitorApp {
    func loadRooms(_ payload:String?=nil) {
        rooms.async {
            let id=payload.flatMap{RoomStore.save($0)}
            let records=RoomStore.read()
            DispatchQueue.main.async{
                self.relay(["kind":"rooms","records":records,"id":id ?? "","failed":payload != nil && id == nil])
            }
        }
    }
    func inspect(_ jpeg:String) {
        let stamp=ProcessInfo.processInfo.systemUptime, ticket=token
        guard !detecting,stamp-lastVision>0.27 else{return}
        lastVision=stamp;detecting=true
        vision.async {
            var boxes=[[Double]](),ok=false
            if let bytes=Data(base64Encoded:jpeg) {
                let request=VNDetectHumanRectanglesRequest()
                request.upperBodyOnly=true
                do{
                    try VNImageRequestHandler(data:bytes,options:[:]).perform([request])
                    for person in request.results ?? [] where person.confidence>=0.55 {
                        let b=person.boundingBox
                        boxes.append([Double(b.minX),Double(1-b.maxY),Double(b.width),Double(b.height)])
                    }
                    ok=true
                }catch{}
            }
            let success=ok, found=boxes
            DispatchQueue.main.async {
                self.detecting=false
                let age=ProcessInfo.processInfo.systemUptime-stamp
                guard ticket==self.token,self.worker != nil,!self.stopping,!self.gotEnd,age<0.9 else{return}
                self.relay(["kind":"people","valid":success,"boxes":found,"age":age])
            }
        }
    }
}

struct ManualCommand: Decodable {
    let key:String, api:String, title:String, note:String, gate:String, advanced:Bool
    static func load(_ file:URL) -> [String:ManualCommand] {
        guard let data=try? Data(contentsOf:file),
              let entries=try? JSONDecoder().decode([ManualCommand].self,from:data),
              Set(entries.map({$0.key})).count==entries.count else{return [:]}
        return Dictionary(uniqueKeysWithValues:entries.map{($0.key,$0)})
    }
}
// A single confirmed request, never a movement. It expires on the first
// missed status, on cancellation, or with the original 30 s confirmation.
struct DriveApproval {
    let id=UUID()
    let prepare:Bool
    let confirmed=ProcessInfo.processInfo.systemUptime
    let deadline:TimeInterval
    init(prepare:Bool,presented:TimeInterval,lastStatus:TimeInterval){
        self.prepare=prepare
        deadline=min(lastStatus+1.25,presented+30)
    }
    func accepts(_ stamp:TimeInterval)->Bool {stamp>confirmed && stamp<deadline}
}
final class SafetyCheck:NSButton {
    weak var accept:NSButton?
    init(_ title:String,accept:NSButton) {
        super.init(frame:.zero)
        self.title=title
        self.accept=accept
        setButtonType(.switch)
        state = .off
        target=self
        action=#selector(validateCheck)
        sizeToFit()
        validateCheck()
    }
    required init?(coder:NSCoder){return nil}
    @objc func validateCheck(){accept?.isEnabled=state == .on}
}
extension MonitorApp {
    var ready:Bool { worker?.isRunning==true && !stopping && !gotEnd && pipe != nil }
    var foreground:Bool { window.isVisible && !window.isMiniaturized && NSApp.isActive && !NSApp.isHidden }
    func permitted(_ action:String,prepare:Bool=false) -> Bool {
        guard ready,foreground,!awaiting,driveApproval==nil,ProcessInfo.processInfo.systemUptime-lastStatus<1.25,
              latest["busy"] as? Bool==false,latest["locked"] as? Bool==false else{return false}
        if prepare {
            return action=="drive" && currentPage=="manual" && !modal && !driveArmed &&
                latest["canPrepareDrive"] as? Bool==true
        }
        guard commands[action] != nil,action != "stopmove" else{return false}
        return (latest["commands"] as? [String])?.contains(action)==true
    }
    func dismissConfirmation(){
        guard let sheet=confirmation,window.attachedSheet===sheet else{return}
        window.endSheet(sheet,returnCode:.abort)
    }
    func releaseDrive(disarm:Bool){
        let required=driving || (disarm && driveArmed)
        driving=false;driveHold=nil
        if disarm {driveApproval=nil;driveArmed=false}
        guard ready,required else{return}
        try? pipe?.write(contentsOf:Data((disarm ? "disarm\n":"release\n").utf8))
    }
    func sendTimed(_ key:String) throws {
        guard ready,let p=pipe else{throw CocoaError(.fileWriteUnknown)}
        try p.write(contentsOf:Data("\(key) \(Date().timeIntervalSince1970)\n".utf8))
    }
    func halt(){
        // StopMove is the only one-click Sport command, even during another action.
        driveApproval=nil;driveArmed=false;driving=false;driveHold=nil
        do {
            try sendTimed("stopmove")
            awaiting=true
            relay(["kind":"action","result":"sending","direction":"stopmove"])
        }catch {relay(["kind":"halt","result":"blocked"])}
    }
    func jog(_ key:String){
        guard ready,foreground,window.isKeyWindow,window.attachedSheet==nil,driveArmed,
              currentPage=="manual",!modal else{
            releaseDrive(disarm:true);relay(["kind":"disarmed"]);return
        }
        if key=="keep" {
            guard driving else{return}
            if let driveHold,!driveHold.isPressed(){
                releaseDrive(disarm:false);return
            }
            do {try sendTimed("keep")}catch{releaseDrive(disarm:true);relay(["kind":"disarmed"])}
            return
        }
        let pressed=DriveHold(key)
        guard (pressed != nil || DriveKey.allCases.contains(where: { $0.direction == key })),
              !driving,permitted("drive") else {
            relay(["kind":"driveDenied"]);return
        }
        if let pressed,!pressed.isPressed(){
            relay(["kind":"action","direction":"drive","result":key.hasPrefix("mouse:") ? "mouseReleased":"keyReleased"]);return
        }
        do {
            try sendTimed(pressed.map { "walk:"+$0.direction } ?? key)
            driveHold=pressed;driving=true;awaiting=true
            relay(["kind":"action","result":"sending","direction":"drive"])
        }catch {releaseDrive(disarm:true);relay(["kind":"disarmed"])}
    }
    func issue(_ action:String,prepare:Bool=false) {
        func reject(){relay(["kind":"action","result":"blocked","direction":action])}
        guard permitted(action,prepare:prepare) else{reject();return}
        do {
            releaseDrive(disarm:true)
            try sendTimed(prepare ? "prepareDrive":action)
            if action=="drive" {driveArmed=true}
            awaiting=true
            relay(["kind":"action","result":"sending","direction":action,"preparing":prepare])
        }catch {reject()}
    }
    func waitForDriveStatus(prepare:Bool,presented:TimeInterval) {
        guard permitted("drive",prepare:prepare),currentPage=="manual",!modal,!driveArmed else {
            relay(["kind":"action","direction":"drive","result":"blocked","driveArmed":false]);return
        }
        let approval=DriveApproval(prepare:prepare,presented:presented,lastStatus:lastStatus)
        driveApproval=approval
        relay(["kind":"action","direction":"drive","result":"sending","checking":true])
        let remaining=max(0,approval.deadline-ProcessInfo.processInfo.systemUptime)
        DispatchQueue.main.asyncAfter(deadline:.now()+remaining){[weak self] in
            guard let self,self.driveApproval?.id==approval.id else{return}
            self.driveApproval=nil
            self.relay(["kind":"action","direction":"drive","result":"expired","driveArmed":false])
        }
    }
    func checkDriveApproval(){
        guard let approval=driveApproval else{return}
        driveApproval=nil
        guard approval.accepts(lastStatus),ProcessInfo.processInfo.systemUptime<approval.deadline,currentPage=="manual",!modal,
              !driveArmed,window.isKeyWindow,window.attachedSheet==nil else {
            relay(["kind":"action","direction":"drive","result":"cancel","driveArmed":false]);return
        }
        // issue rechecks the new permission for exactly the approved gait.
        issue("drive",prepare:approval.prepare)
    }
    func confirm(_ action:String) {
        let prepare=action=="drive" && latest["canPrepareDrive"] as? Bool==true
        guard let item=commands[action],permitted(action,prepare:prepare),window.attachedSheet==nil else{
            relay(["kind":"action","result":"blocked","direction":action]);return
        }
        let ticket=token,presented=ProcessInfo.processInfo.systemUptime
        let sheet=NSAlert()
        let read=item.gate=="read",dynamic=item.gate=="dynamic"
        sheet.messageText=prepare ? "Enable Free Walk and driving":item.title+" · "+item.api
        let caution="Keep the unloaded Go2 in sight without trays or attachments. Use a flat, dry surface with at least 2 m clear in all directions. Center the sticks and keep the remote ready. No other command or route may be active."
        let high="Use only in a large, isolated area without people, animals, obstacles or drops in the path. Jumps and rotations may continue after StopMove."
        var message=item.note
        if action=="drive" {
            if prepare {
                message="Your Mac will request Free Walk (FreeWalk). The Go2 may change posture. Driving is enabled only after checking mode and stability.\n\n"+message
            }
            message+=" The rear may be a blind spot. A saved map cannot confirm clearance. Use one key at a time. Switching windows disables driving."
        }
        if !read {
            message+="\n\n"+caution
            if dynamic {message+="\n\n"+high}
            message+="\n\nPhysical command. Disconnecting does not stop the Go2."
        }
        sheet.informativeText=message+" Confirm within 30 seconds."
        sheet.addButton(withTitle:"Cancel")
        let accept=sheet.addButton(withTitle:read ? "Read":action=="drive" ? "Enable driving":"Send to Go2")
        var check:SafetyCheck?
        if item.advanced {
            sheet.alertStyle = .warning
            check=SafetyCheck(dynamic ? "I checked the area, compatibility and absence of any load":"I checked clearance and removed all accessories",accept:accept)
            sheet.accessoryView=check
        }
        confirmation=sheet.window
        sheet.beginSheetModal(for:window){[weak self] choice in
            guard let self=self,ticket==self.token else{return}
            self.confirmation=nil
            if choice == .alertSecondButtonReturn && accept.isEnabled && (!item.advanced || check?.state == .on) && ProcessInfo.processInfo.systemUptime-presented<30 {
                if action=="drive"{self.waitForDriveStatus(prepare:prepare,presented:presented)}
                else{self.issue(action)}
            } else {
                self.relay(["kind":"action","direction":action,"result":choice == .alertFirstButtonReturn ? "cancel":"expired"])
            }
        }
        DispatchQueue.main.asyncAfter(deadline:.now()+30){[weak self,weak shown=sheet.window] in
            guard let self=self,let shown=shown,self.confirmation===shown else{return}
            self.dismissConfirmation()
        }
    }
}
