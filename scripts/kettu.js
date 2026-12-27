// osascript -l JavaScript。IDEA 可隐藏控制台，提示在当前屏幕显示，不激活应用或请求通知权限。
ObjC.import('AppKit');

function run([title, message]) {
    const app = $.NSApplication.sharedApplication;
    app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
    const screen = $.NSScreen.mainScreen.visibleFrame;
    const width = Math.min(380, screen.size.width - 40);
    const padding = 16;
    const textWidth = width - 2 * padding;
    const heading = $.NSTextField.labelWithString(title);
    heading.font = $.NSFont.boldSystemFontOfSize(14);
    const body = $.NSTextField.wrappingLabelWithString(message);
    body.font = $.NSFont.systemFontOfSize(13);
    body.preferredMaxLayoutWidth = textWidth;
    body.maximumNumberOfLines = 8;
    const bodyHeight = Math.ceil(body.fittingSize.height);
    const height = 2 * padding + 24 + bodyHeight;
    const frame = $.NSMakeRect(
        screen.origin.x + screen.size.width - width - 20,
        screen.origin.y + screen.size.height - height - 16,
        width,
        height,
    );
    const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
        frame,
        $.NSWindowStyleMaskNonactivatingPanel,
        $.NSBackingStoreBuffered,
        false,
    );
    panel.title = title;
    panel.level = $.NSStatusWindowLevel;
    panel.collectionBehavior =
        $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.hidesOnDeactivate = false;
    panel.ignoresMouseEvents = true;
    panel.opaque = false;
    panel.backgroundColor = $.NSColor.clearColor;
    panel.hasShadow = true;
    const content = $.NSVisualEffectView.alloc.initWithFrame($.NSMakeRect(0, 0, width, height));
    content.material = $.NSVisualEffectMaterialPopover;
    content.state = $.NSVisualEffectStateActive;
    content.wantsLayer = true;
    content.layer.cornerRadius = 14;
    content.layer.masksToBounds = true;
    heading.frame = $.NSMakeRect(padding, padding + bodyHeight + 6, textWidth, 18);
    body.frame = $.NSMakeRect(padding, padding, textWidth, bodyHeight);
    content.addSubview(heading);
    content.addSubview(body);
    panel.contentView = content;
    panel.orderFrontRegardless;
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(5));
    panel.orderOut(null);
}
