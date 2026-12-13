import MetaAdzUI
import SwiftUI

@main
struct MetaAdzApp: App {
    @State private var app = AppModel()

    var body: some Scene {
        WindowGroup {
            MetaAdzRoot { PhoneShell() }
                .environment(app)
        }
    }
}
