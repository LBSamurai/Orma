import AppKit
// Render template masks from the local Mac's system symbol catalogue for WKWebView.
let _ = NSApplication.shared
let names = [
 "cube":"cube","sidebar":"sidebar.right","stack":"square.3.layers.3d","surface":"square.stack.3d.up","expand":"arrow.up.left.and.arrow.down.right","collapse":"arrow.down.right.and.arrow.up.left",
 "gear":"gearshape","link":"antenna.radiowaves.left.and.right","right":"chevron.right","left":"chevron.left","down":"chevron.down","info":"info.circle","battery":"battery.75","lidar":"sensor.tag.radiowaves.forward","video":"video","scan":"viewfinder","status":"info.circle","lock":"lock","shield":"hand.raised","key":"key","undo":"arrow.uturn.backward","add":"plus","subtract":"minus","reset":"arrow.counterclockwise","zoom":"arrow.up.left.and.arrow.down.right","exit":"arrow.down.right.and.arrow.up.left","timer":"timer","play":"play.fill","pause":"pause.fill","check":"checkmark","close":"xmark","map":"map","event":"person","warning":"exclamationmark.triangle","list":"list.bullet","room":"square.dashed","forward":"arrow.up","back":"arrow.down","turnL":"arrow.counterclockwise","turnR":"arrow.clockwise","goLeft":"arrow.left","goRight":"arrow.right","pencil":"pencil","filter":"slider.horizontal.3","delete":"trash","wave":"waveform.path.ecg","eye":"eye","cloud":"dot.radiowaves.left.and.right","Posture":"viewfinder","Drive":"steeringwheel","Gestures":"hand.raised","Stance":"slider.horizontal.3","Gaits":"pawprint","Options":"gearshape","Advanced":"exclamationmark.triangle","All":"square.grid.2x2","up":"arrow.up","lower":"arrow.down","pose":"rotate.3d","save":"square.and.arrow.down","power":"power","search":"magnifyingglass","arrow":"location.north.fill"]
var rules = ""
for (key,name) in names.sorted(by:{$0.key<$1.key}) {
    guard let image=NSImage(systemSymbolName:name,accessibilityDescription:nil)?.withSymbolConfiguration(.init(pointSize:64,weight:.regular)) else {fatalError(name)}
    let surface=NSImage(size:NSSize(width:88,height:88))
    surface.lockFocus()
    let sz=image.size, k=84/max(sz.width,sz.height)
    let w=sz.width*k,h=sz.height*k
    image.draw(in:NSRect(x:(88-w)/2,y:(88-h)/2,width:w,height:h))
    surface.unlockFocus()
    let data=NSBitmapImageRep(data:surface.tiffRepresentation!)!.representation(using:.png,properties:[:])!
    rules += "[data-symbol=\"\(key)\"]{--icon:url(data:image/png;base64,\(data.base64EncodedString()))}\n"
}
try rules.write(toFile:"ui/symbols.css",atomically:true,encoding:.utf8)
