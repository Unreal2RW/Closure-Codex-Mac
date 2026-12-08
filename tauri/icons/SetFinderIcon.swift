import AppKit

let args = CommandLine.arguments
guard args.count == 3, let icon = NSImage(contentsOfFile: args[1]),
      NSWorkspace.shared.setIcon(icon, forFile: args[2], options: []) else {
    fputs("无法设置 Finder 自定义图标。\n", stderr)
    exit(1)
}
