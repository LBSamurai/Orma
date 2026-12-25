import AppKit
import WebKit

private let sectionID=NSToolbarItem.Identifier("Orma.Sections")
private let toolsID=NSToolbarItem.Identifier("Orma.Options")
private let disconnectID=NSToolbarItem.Identifier("Orma.Session")
private let pages=["robot","rooms","service"]

extension MonitorApp: NSToolbarDelegate, NSMenuItemValidation {
    func configureUI(_ config:WKWebViewConfiguration) {
        config.userContentController.addUserScript(WKUserScript(
            source:"window.OrmaMac=true;document.documentElement?.classList.add('native')",
            injectionTime:.atDocumentStart,forMainFrameOnly:true))
        let bar=NSToolbar(identifier:"Orma")
        bar.allowsUserCustomization=false
        bar.delegate=self
        bar.displayMode = .iconOnly
        bar.centeredItemIdentifiers=[sectionID]
        window.toolbarStyle = .unified
        window.toolbar=bar
        window.titleVisibility = .visible
        window.backgroundColor = .white
        window.titlebarAppearsTransparent=true
        window.titlebarSeparatorStyle = .none
    }
    func toolbarDefaultItemIdentifiers(_ toolbar:NSToolbar)->[NSToolbarItem.Identifier] {
        [.flexibleSpace,sectionID,.flexibleSpace,toolsID]
    }
    func toolbarAllowedItemIdentifiers(_ toolbar:NSToolbar)->[NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)+[disconnectID]
    }
    func toolbar(_ toolbar:NSToolbar,itemForItemIdentifier id:NSToolbarItem.Identifier,willBeInsertedIntoToolbar flag:Bool)->NSToolbarItem? {
        let item=NSToolbarItem(itemIdentifier:id)
        item.target=self
        item.autovalidates=false
        switch id {
        case sectionID:
            let control=NSSegmentedControl(labels:["Robot","Rooms","Simulation"],trackingMode:.selectOne,target:self,action:#selector(selectPage(_:)))
            control.segmentStyle = .rounded
            control.controlSize = .large
            control.font = .systemFont(ofSize:14,weight:.medium)
            for i in 0..<3 {control.setWidth(94,forSegment:i)}
            control.selectedSegment=0
            control.setAccessibilityLabel("Orma sections")
            item.label="View"
            item.view=control
            sections=control
        case toolsID:
            item.label="Settings"
            item.toolTip="Settings (⌘,)"
            let gear=NSButton(image:NSImage(systemSymbolName:"gearshape",accessibilityDescription:item.label)!,target:self,action:#selector(settings))
            gear.isBordered=false
            gear.controlSize = .large
            gear.symbolConfiguration=NSImage.SymbolConfiguration(pointSize:19,weight:.medium)
            gear.contentTintColor = .secondaryLabelColor
            gear.setAccessibilityLabel(item.label)
            gear.sizeToFit()
            gear.setFrameSize(NSSize(width:36,height:32))
            item.view=gear
        case disconnectID:
            item.label="Disconnect"
            let button=NSButton(title:item.label,target:self,action:#selector(disconnect))
            button.isBordered=false
            button.contentTintColor = .controlAccentColor
            button.font = .systemFont(ofSize:14,weight:.medium)
            button.sizeToFit()
            item.view=button
        default:return nil
        }
        return item
    }
    func navigate(_ value:String){
        guard window.attachedSheet==nil,!modal else{return}
        if ["pending","closing"].contains(sessionMode) && pages.contains(value) {return}
        window.makeFirstResponder(web)
        relay(["kind":"shortcut","value":value])
    }
    @objc func selectPage(_ source:NSSegmentedControl){
        let index=source.selectedSegment
        source.selectedSegment=pages.firstIndex(of:currentPage) ?? 0
        if pages.indices.contains(index) {navigate(pages[index])}
    }
    @objc func settings(){navigate("settings")}
    @objc func disconnect(){navigate("disconnect")}
    func validateMenuItem(_ item:NSMenuItem)->Bool {
        if window?.attachedSheet != nil || modal {return false}
        guard let value=item.representedObject as? String else{return true}
        if value=="save" {return currentPage=="rooms" && documentState.hasSuffix("001")}
        if value=="search" {return ["off","connected"].contains(sessionMode) && documentState.dropFirst(2).first=="0"}
        if pages.contains(value) || value=="manual" {
            item.state=value==currentPage ? .on:.off
            return sessionMode=="off" || sessionMode=="connected"
        }
        return true
    }
    func updateInterface(_ action:String)->Bool {
        if action.hasPrefix("ui:") {
            let mode=String(action.dropFirst(3))
            guard ["connected","pending","off","closing"].contains(mode) else{return true}
            sessionMode=mode
            sections?.isEnabled=(mode=="connected" || mode=="off") && !modal
            if let bar=window.toolbar {
                if let i=bar.items.firstIndex(where:{$0.itemIdentifier==disconnectID}) {
                    if mode != "connected"{bar.removeItem(at:i)}
                }else if mode=="connected"{bar.insertItem(withItemIdentifier:disconnectID,at:max(0,bar.items.count-1))}
            }
        }else if action.hasPrefix("tab:") {
            let page=String(action.dropFirst(4))
            if pages.contains(page) || page=="manual" {
                if page != "manual" {endCapture()}
                currentPage=page
                sections?.selectedSegment=pages.firstIndex(of:page) ?? 0
            }
        }else if action.hasPrefix("document:") {
            let state=String(action.dropFirst(9))
            if state.count==4 && state.allSatisfy({$0=="0" || $0=="1"}) {
                if state.dropFirst(2).first=="0"{endCapture()}
                documentState=state
                window.isDocumentEdited=state.first=="1"
            }
        }else if action=="modal:on" || action=="modal:off" {
            modal=action=="modal:on"
            sections?.isEnabled = !modal && ["off","connected"].contains(sessionMode)
        }else if action=="closeApproved" {
            if closeRequested && !modal && window.attachedSheet==nil {
                closeApproved=true
                window.performClose(nil)
            }
        }else if action=="focusSettings" {
            if let gear=window.toolbar?.items.first(where:{$0.itemIdentifier==toolsID})?.view {
                window.makeFirstResponder(gear)
            }
        }else if action=="guide" || action=="licenses" {
            let name=action=="guide" ? "Guide.txt":"Licenses.txt"
            NSWorkspace.shared.open(resources.appendingPathComponent(name))
        }else{return false}
        return true
    }
    func mayClose()->Bool {
        if closeApproved || window==nil {return true}
        if window.attachedSheet != nil || modal {return false}
        if documentState.hasPrefix("000") {return true}
        if window.isMiniaturized {window.deminiaturize(nil)}
        if NSApp.isHidden {NSApp.unhide(nil)}
        closeRequested=true
        relay(["kind":"closeRequest"])
        return false
    }
    func windowShouldClose(_ sender:NSWindow)->Bool {mayClose()}
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        mayClose() ? .terminateNow:.terminateCancel
    }
}
