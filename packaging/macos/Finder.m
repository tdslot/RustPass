// Only linked by the macOS bundle script. AppKit sends document events on the main thread.
#import <Cocoa/Cocoa.h>
typedef bool (*Receiver)(const char *);
static Receiver deliver;
@interface RustPassDocuments : NSObject
@end
@implementation RustPassDocuments
- (void)openDocument:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
    NSAppleEventDescriptor *items = [event paramDescriptorForKeyword:keyDirectObject];
    NSURL *url = items.numberOfItems == 1 ? [items descriptorAtIndex:1].fileURLValue : nil;
    if (url.isFileURL && [url.pathExtension.lowercaseString isEqualToString:@"kdbx"] &&
        deliver(url.fileSystemRepresentation)) return;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Please open one local KDBX file at a time";
    alert.informativeText = @"If RustPass is already in use, choose Open in RustPass to select another database.";
    [alert runModal];
}
@end
void rustpass_install_finder(Receiver receive) {
    static RustPassDocuments *handler;
    deliver = receive;
    handler = [RustPassDocuments new];
    [[NSAppleEventManager sharedAppleEventManager]
        setEventHandler:handler andSelector:@selector(openDocument:reply:)
        forEventClass:kCoreEventClass andEventID:kAEOpenDocuments];
}
