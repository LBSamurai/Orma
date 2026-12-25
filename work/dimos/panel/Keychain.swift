import Foundation
import Security

// Local login Keychain. Keep email and password out of searchable attributes.
struct Keychain {
    let service: String
    init(_ service: String = "local.orma.monitor.unitree.v1") { self.service = service }
    private var query: [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:service,
         kSecAttrAccount as String:"Orma Go2 PRO",
         kSecUseDataProtectionKeychain as String:false]
    }
    struct Failure: Error { let code: OSStatus }
    func present() -> Bool {
        var q = query
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        q[kSecReturnAttributes as String] = true
        var item:CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary,&item) == errSecSuccess
    }
    func load() throws -> Data? {
        var q = query
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        q[kSecReturnData as String] = true
        var item:CFTypeRef?
        let code = SecItemCopyMatching(q as CFDictionary,&item)
        if code == errSecItemNotFound {return nil}
        guard code == errSecSuccess, let d = item as? Data, d.count<4000,
              let v = (try? JSONSerialization.jsonObject(with:d)) as? [String],
              v.count == 2, v[0].contains("@"), !v[1].isEmpty
        else {throw Failure(code:code == errSecSuccess ? errSecDecode:code)}
        return d
    }
    func save(_ data:Data) throws {
        let changes:[String:Any] = [kSecAttrLabel as String:"Orma · Unitree Go2 PRO",
                                    kSecValueData as String:data]
        var code = SecItemAdd(query.merging(changes){_,v in v} as CFDictionary,nil)
        if code == errSecDuplicateItem {
            code = SecItemUpdate(query as CFDictionary,changes as CFDictionary)
        }
        guard code == errSecSuccess else {throw Failure(code:code)}
        guard try load() == data else {throw Failure(code:errSecDecode)}
    }
    func remove() throws {
        let code = SecItemDelete(query as CFDictionary)
        guard code == errSecSuccess || code == errSecItemNotFound else {throw Failure(code:code)}
    }
}
