import Foundation
@main struct TestPortachiavi {
 static func main() throws {
    let vault = Keychain("local.orma.monitor.test." + UUID().uuidString)
    let empty = try vault.load()
    precondition(!vault.present() && empty == nil)
    let first = try JSONSerialization.data(withJSONObject:["test@example.invalid",UUID().uuidString])
    let second = try JSONSerialization.data(withJSONObject:["second@example.invalid",UUID().uuidString])
    try vault.save(first)
    defer {try? vault.remove()}
    precondition(vault.present())
    try vault.save(second)
    let current = try vault.load()
    precondition(current == second)
    try vault.remove()
    let last = try vault.load()
    precondition(!vault.present() && last == nil)
    print("Temporary Keychain item created, read, updated and removed")
 }
}
