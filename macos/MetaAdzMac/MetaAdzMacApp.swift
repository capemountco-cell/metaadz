import MetaAdzUI
import SwiftUI

@main
struct MetaAdzMacApp: App {
    @State private var app = AppModel()

    var body: some Scene {
        WindowGroup("MetaAdz") {
            MetaAdzRoot { SidebarShell() }
                .environment(app)
                .frame(minWidth: 980, minHeight: 640)
        }
        .commands {
            CommandGroup(after: .newItem) {
                Button("Refresh") { app.bump() }.keyboardShortcut("r")
            }
        }
        Settings {
            NavigationStack { SettingsScreen() }
                .environment(app)
                .frame(width: 520, height: 560)
        }
    }
}
