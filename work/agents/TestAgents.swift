import AppKit
import WebKit

// The test handler forwards only interface state and session toggles.
// There is no navigation delegate, credential check, room store or robot.
final class TestHandler:NSObject,WKScriptMessageHandler {
    let host=MonitorApp()
    var rejected=[String]()
    func userContentController(_ c:WKUserContentController,didReceive msg:WKScriptMessage) {
        guard let action=msg.body as? String else{return}
        if ["agents:on","agents:off"].contains(action){host.agentAction(action)}
        else if ["ui:","tab:","document:","modal:","focusSettings"].contains(where:action.hasPrefix){
            _=host.updateInterface(action)
        }else{rejected.append(action)}
    }
}

@main struct TestAgents {
    @MainActor static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let handler=TestHandler(), host=handler.host
        let config=WKWebViewConfiguration()
        config.websiteDataStore=WKWebsiteDataStore.nonPersistent()
        config.userContentController.add(handler,name:"go2")
        let frame=NSRect(x:0,y:0,width:1060,height:680)
        host.window=NSWindow(contentRect:frame,styleMask:[.titled,.resizable],backing:.buffered,defer:false)
        host.configureUI(config)
        host.web=WKWebView(frame:frame,configuration:config)
        host.window.contentView=host.web
        let root=URL(fileURLWithPath:CommandLine.arguments[1])
        host.agentDirectory=root.appendingPathComponent("Library/Application Support/Orma/Agents")
        host.mainPage=URL(fileURLWithPath:CommandLine.arguments[2]).standardizedFileURL
        let endpoint=host.agentDirectory.appendingPathComponent("v1.sock")
        host.web.loadFileURL(host.mainPage,allowingReadAccessTo:host.mainPage.deletingLastPathComponent())
        func check(_ expression:String)throws{
            let deadline=Date().addingTimeInterval(8)
            var waiting=false,passed=false
            while !passed && deadline.timeIntervalSinceNow>0 {
                if !waiting {
                    waiting=true
                    host.web.evaluateJavaScript(expression){v,_ in passed=v as? Bool==true;waiting=false}
                }
                RunLoop.current.run(until:Date().addingTimeInterval(0.03))
            }
            if !passed{throw NSError(domain:"WebKit",code:1,userInfo:[NSLocalizedDescriptionKey:expression])}
        }
        try check("typeof window.ormaAgent==='function' && !ormaAgent('status',{}).ok")
        precondition(!host.agents.active && !FileManager.default.fileExists(atPath:endpoint.path))
        func toggle(){
            host.web.evaluateJavaScript("for(let key of ['gear','showAgents','toggleAgents'])document.getElementById(key).click()")
        }
        toggle()
        try check("ormaAgent('status',{}).ok")
        precondition(host.agents.active)
        let second=AgentChannel()
        do {try second.start(in:host.agentDirectory){_,_,_ in };fatalError("Duplicate listener")}
        catch {}
        func client(_ mode:String)throws{
            let task=Process()
            task.executableURL=URL(fileURLWithPath:"/usr/bin/env")
            task.arguments=["node","bridge-check.mjs",mode]
            task.environment=["HOME":root.path,"PATH":ProcessInfo.processInfo.environment["PATH"]!]
            try task.run()
            let deadline=Date().addingTimeInterval(15)
            while task.isRunning && deadline.timeIntervalSinceNow>0{
                RunLoop.current.run(until:Date().addingTimeInterval(0.03))
            }
            if task.isRunning {task.terminate()}
            task.waitUntilExit()
            guard task.terminationStatus==0 else{exit(1)}
        }
        try client("offline")
        host.web.evaluateJavaScript("receive({kind:'connected'});receive({kind:'status',soc:63,motor:37,posture:'up',canDown:true,locked:false,busy:false,commands:['down'],privateValue:'REDACT_ME'})")
        try check("document.body.classList.contains('connected')")
        try client("connected")
        host.relay(["kind":"closed"])
        try check("document.body.classList.contains('off')")
        toggle()
        try check("!ormaAgent('status',{}).ok")
        precondition(!host.agents.active && !FileManager.default.fileExists(atPath:endpoint.path))
        try client("revoked")
        precondition(handler.rejected.isEmpty)
        print("WebKit, local connection, MCP and revocation passed. No robot or archive requests.")
    }
}
