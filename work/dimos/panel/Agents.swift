import AppKit
import WebKit
import Darwin

// One bounded, newline-delimited JSON request per local connection. The app
// creates this endpoint only after an explicit click. All state lives on main.
final class AgentChannel {
    typealias Object = [String:Any]
    typealias Reply = (Object) -> Void
    typealias Handler = (String, Object, @escaping Reply) -> Void
    static let directory = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
        .appendingPathComponent("Orma/Agents",isDirectory:true)
    private var listener:DispatchSourceRead?
    private var directoryFD:Int32 = -1
    private var clients = [Int32:DispatchSourceRead]()
    private var path = ""
    var active:Bool { listener != nil }

    func start(in dir:URL = directory, handle:@escaping Handler) throws {
        if active {return}
        let fm = FileManager.default
        try fm.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let lock = open(dir.path,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
        guard lock >= 0 else {throw CocoaError(.fileWriteNoPermission)}
        var metadata = stat()
        guard fstat(lock,&metadata)==0,metadata.st_uid==geteuid(),metadata.st_mode & 0o077 == 0,
              flock(lock,LOCK_EX|LOCK_NB)==0 else {
            close(lock);throw CocoaError(.fileWriteNoPermission)
        }
        directoryFD=lock
        let fd=socket(AF_UNIX,SOCK_STREAM,0)
        var bound=false
        let file=dir.appendingPathComponent("v1.sock").path
        defer {
            if !active {
                if bound {unlink(file)}
                if fd>=0 {close(fd)}
                close(directoryFD);directoryFD = -1
            }
        }
        var address=sockaddr_un()
        address.sun_family=sa_family_t(AF_UNIX)
        address.sun_len=UInt8(MemoryLayout<sockaddr_un>.size)
        guard fd>=0,file.utf8.count<MemoryLayout.size(ofValue:address.sun_path),
              fcntl(fd,F_SETFL,O_NONBLOCK)==0,fcntl(fd,F_SETFD,FD_CLOEXEC)==0 else {
            throw CocoaError(.fileWriteUnknown)
        }
        // A crash can leave a stale socket. Never remove a regular file or symlink.
        if lstat(file,&metadata)==0 {
            guard metadata.st_mode & S_IFMT == S_IFSOCK,metadata.st_uid==geteuid(),unlink(file)==0
                else {throw CocoaError(.fileWriteFileExists)}
        }
        _=withUnsafeMutableBytes(of:&address.sun_path){dst in
            file.withCString{src in memcpy(dst.baseAddress!,src,file.utf8.count+1)}
        }
        bound=withUnsafePointer(to:&address){addr in
            addr.withMemoryRebound(to:sockaddr.self,capacity:1){
                Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size))==0
            }
        }
        guard bound,chmod(file,0o600)==0,listen(fd,8)==0 else {throw CocoaError(.fileWriteUnknown)}
        path=file
        let source=DispatchSource.makeReadSource(fileDescriptor:fd,queue:.main)
        source.setEventHandler { [weak self] in
            guard let self=self,self.listener?.handle==UInt(fd) else{return}
            let peer=accept(fd,nil,nil)
            guard peer>=0 else{return}
            var uid=uid_t(),gid=gid_t(),one:Int32=1
            guard self.clients.count<8,getpeereid(peer,&uid,&gid)==0,uid==geteuid(),
                  fcntl(peer,F_SETFL,O_NONBLOCK)==0,fcntl(peer,F_SETFD,FD_CLOEXEC)==0,
                  setsockopt(peer,SOL_SOCKET,SO_NOSIGPIPE,&one,socklen_t(MemoryLayout<Int32>.size))==0
                else {close(peer);return}
            self.read(peer,handle)
        }
        source.setCancelHandler{close(fd)}
        listener=source
        source.resume()
    }

    private func read(_ fd:Int32,_ handle:@escaping Handler){
        let source=DispatchSource.makeReadSource(fileDescriptor:fd,queue:.main)
        clients[fd]=source
        var buffer=Data(),pending=false
        let finish:(Object?)->Void = { [weak self,weak source] result in
            guard let self=self,let source=source,self.clients[fd] === source else{return}
            if let result=result,var data=try? JSONSerialization.data(withJSONObject:result),data.count<16384 {
                data.append(10)
                _=data.withUnsafeBytes{Darwin.send(fd,$0.baseAddress!,$0.count,0)}
            }
            self.clients.removeValue(forKey:fd)?.cancel()
        }
        source.setEventHandler {
            var bytes=[UInt8](repeating:0,count:4096)
            let count=Darwin.read(fd,&bytes,bytes.count)
            if count<0 && (errno==EAGAIN || errno==EINTR){return}
            guard count>0,!pending,buffer.count+count<=4096 else{finish(nil);return}
            buffer.append(contentsOf:bytes.prefix(count))
            guard let end=buffer.firstIndex(of:10) else{return}
            guard end==buffer.count-1,
                  let object=try? JSONSerialization.jsonObject(with:buffer) as? Object,
                  object.count==2,let tool=object["tool"] as? String,let args=object["args"] as? Object,
                  ["status","plan_route","simulate_route","preview_route","control_preview"].contains(tool) else{
                finish(["ok":false,"code":"invalid_request"]);return
            }
            pending=true
            handle(tool,args){result in finish(result)}
        }
        source.setCancelHandler{close(fd)}
        source.resume()
        DispatchQueue.main.asyncAfter(deadline:.now()+4){finish(nil)}
    }

    func stop(){
        guard active else{return}
        listener?.cancel();listener=nil
        for client in clients.values {client.cancel()}
        clients.removeAll()
        unlink(path);path=""
        close(directoryFD);directoryFD = -1
    }
    deinit {stop()}
}

extension MonitorApp {
    func endSharing(){
        agents.stop()
        window?.title="Orma"
    }

    func agentAction(_ action:String){
        if action=="agents:copy" {
            let root=(0..<4).reduce(Bundle.main.bundleURL){url,_ in url.deletingLastPathComponent()}
            let file=root.appendingPathComponent("orma")
            let config=["mcpServers":["orma":["command":file.path,"args":["mcp"]] as [String:Any]]]
            var copied=false
            if FileManager.default.isExecutableFile(atPath:file.path),
               let data=try? JSONSerialization.data(withJSONObject:config,options:[.prettyPrinted,.withoutEscapingSlashes]) {
                NSPasteboard.general.clearContents()
                copied=NSPasteboard.general.setString(String(decoding:data,as:UTF8.self),forType:.string)
            }
            relay(["kind":"agents","copied":copied]);return
        }
        if action=="agents:off" {endSharing()}
        else if action=="agents:on" {
            do {
                try agents.start(in:agentDirectory){[weak self] tool,args,reply in
                    self?.answerAgent(tool,args,reply)
                }
                window.title="Orma · AI enabled"
            }catch{relay(["kind":"agents","active":false,"error":true]);return}
        }else{return}
        relay(["kind":"agents","active":agents.active])
    }

    func answerAgent(_ tool:String,_ args:AgentChannel.Object,_ reply:@escaping AgentChannel.Reply){
        guard agents.active,web.url?.standardizedFileURL==mainPage.standardizedFileURL else {
            reply(["ok":false,"code":"inactive"]);return
        }
        if tool != "status" && (awaiting || driveArmed || driving || confirmation != nil) {
            reply(["ok":false,"code":"busy","message":"Wait for the manual command to finish."]);return
        }
        if tool=="preview_route" || tool=="control_preview" {
            guard worker==nil,sessionMode=="off",!checking,!awaiting,!driveArmed,!driving,
                  window.attachedSheet==nil,!modal,!window.isMiniaturized,!NSApp.isHidden else{
                reply(["ok":false,"code":"busy","message":"Previews require a visible app and a disconnected Go2."]);return
            }
        }
        // WK passes arguments as data. Never relay an agent message to go2 or
        // interpret it as a shortcut, a native action, or JavaScript source.
        web.callAsyncJavaScript("return window.ormaAgent(tool, args)",
            arguments:["tool":tool,"args":args],in:nil,in:.page) { result in
            if case .success(let value)=result,let object=value as? AgentChannel.Object {reply(object)}
            else {reply(["ok":false,"code":"panel_unavailable"])}
        }
    }
}
