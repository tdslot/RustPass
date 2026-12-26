#!/bin/bash
# Self-contained macOS test harness. Does not edit previous project directories.
set -euo pipefail
umask 077
original="${PWD:-}"
cd "$HOME"
for tool in python3 git cargo xcrun; do
    command -v "$tool" >/dev/null || { echo "Missing tool: $tool"; exit 1; }
done
root="$HOME/Library/Caches/RustPass-MacLab/resize-47-c588677-r1"
mkdir -p "$root"
cd "$root"
echo "MacLab | $root"
cat > bridge.m <<'MACLAB_END'
#define GL_SILENCE_DEPRECATION
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <AVFoundation/AVFoundation.h>
#import <OpenGL/gl3.h>
#import <OpenGL/OpenGL.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>

static BOOL captionFrench;

@interface LabView : NSView
@end
@implementation LabView
- (NSView *)hitTest:(NSPoint)p { return nil; }
- (void)drawRect:(NSRect)rect {
    [[NSColor colorWithSRGBRed:.012 green:.094 blue:.08 alpha:1] setFill];
    NSRectFill(self.bounds);
    CGFloat x=NSMidX(self.bounds), y=NSMidY(self.bounds)+30;
    NSColor *mint=[NSColor colorWithSRGBRed:.28 green:.98 blue:.83 alpha:1];
    [mint setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(x-21,y+20,42,42)] fill];
    NSBezierPath *foot=[NSBezierPath bezierPath];
    [foot moveToPoint:NSMakePoint(x-16,y+30)];
    [foot lineToPoint:NSMakePoint(x+16,y+30)];
    [foot lineToPoint:NSMakePoint(x+23,y+2)];
    [foot lineToPoint:NSMakePoint(x-23,y+2)];
    [foot closePath]; [foot fill];
    [[NSColor colorWithSRGBRed:.012 green:.094 blue:.08 alpha:1] setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(x-10,y+31,20,20)] fill];
    NSRectFill(NSMakeRect(x-6,y+13,12,24));
    for(int i=0;i<2;i++){
        NSString *s=i?(captionFrench?@"Protégé":@"Protected"):@"RustPass";
        NSDictionary *attrs=@{NSFontAttributeName:[NSFont systemFontOfSize:i?16:24 weight:NSFontWeightSemibold],
            NSForegroundColorAttributeName:i?mint:NSColor.whiteColor};
        [s drawAtPoint:NSMakePoint(x-[s sizeWithAttributes:attrs].width/2,y-(i?70:46)) withAttributes:attrs];
    }
    // The capture card never includes a filename, username or vault state.
    NSString *line1=captionFrench?@"La protection contre les captures d’écran est activée.":@"Screen capture protection is on.";
    NSString *line2=captionFrench?@"Les données du coffre sont masquées dans cette capture ou cet enregistrement.":@"Vault details are hidden in this screenshot or recording.";
    NSMutableParagraphStyle *style=[NSMutableParagraphStyle new];
    style.alignment=NSTextAlignmentCenter;
    style.lineSpacing=3;
    NSDictionary *caption=@{NSFontAttributeName:[NSFont systemFontOfSize:14 weight:NSFontWeightRegular],
        NSForegroundColorAttributeName:[NSColor colorWithSRGBRed:.74 green:.85 blue:.82 alpha:1],
        NSParagraphStyleAttributeName:style};
    CGFloat width=MIN(560.0,MAX(1.0,NSWidth(self.bounds)-40));
    NSString *message=[NSString stringWithFormat:@"%@\n%@",line1,line2];
    NSStringDrawingOptions opts=NSStringDrawingUsesLineFragmentOrigin|NSStringDrawingUsesFontLeading;
    CGFloat height=ceil([message boundingRectWithSize:NSMakeSize(width,CGFLOAT_MAX)
                                         options:opts attributes:caption context:nil].size.height)+2;
    [message drawWithRect:NSMakeRect(x-width/2,y-84-height,width,height)
                  options:opts attributes:caption context:nil];
}
@end

static __weak NSView *labHost;
static BOOL drawing;
static LabView *cover;
// Let AppKit anchor the video canvas in view coordinates. Never reposition the
// video sublayer in a changing Core Animation coordinate system during a drag.
static NSView *canvas;
static unsigned canvasChanges;
static NSView *previousCanvas;
static AVSampleBufferDisplayLayer *video;
static AVSampleBufferDisplayLayer *previousVideo;
static CGFloat surfaceScale;
static unsigned surfaceW, surfaceH, swaps, expires, superseded;
static double heldSince, readySince, maxWaitMs;
static unsigned overlapSamples,overlaps;
static BOOL hasSample;

static BOOL firstFrame(AVSampleBufferDisplayLayer *layer) {
    if (@available(macOS 14.4, *)) return layer && layer.readyForDisplay;
    return NO;
}

static void releasePrevious(void) {
    [previousVideo removeFromSuperlayer];
    [previousCanvas removeFromSuperview];
    previousVideo=nil;
    previousCanvas=nil;
    readySince=0;
    overlapSamples=0;
}

// A ready sample is not a presentation fence. Keep the protected backing
// surface through a short overlap, without blocking the AppKit main thread.
static int transition(double now, int ready) {
    if(!ready) readySince=0;
    else if(readySince==0) readySince=now;
    if(ready && overlapSamples>=2 && now-readySince>=0.035) return 1;
    if(now-heldSince>=0.120) return -1;
    return 0;
}

static void promoteIfReady(void) {
    if(!previousCanvas) return;
    double now=CACurrentMediaTime();
    int state=transition(now,hasSample && firstFrame(video));
    if(!state) return;
    maxWaitMs=fmax(maxWaitMs,(now-heldSince)*1000);
    [CATransaction begin]; [CATransaction setDisableActions:YES];
    releasePrevious();
    [CATransaction commit];
    if(state>0) swaps++; else expires++;
}
static GLuint fbo, color;
static unsigned W,H,capW,capH;
static GLuint flipFBO,flipColor;
static CVPixelBufferPoolRef pool;
static unsigned poolW,poolH;
static BOOL resizing;
static double resizeUntil;
static unsigned changed,allocs,reads;
static double readMs,prevStart,maxGap;
static int settle, retryCount;
static BOOL needsRetry,report,skipOnce;
static unsigned hostW,hostH,stale,busy,updates;
static CGFloat lastScale;
static unsigned outW,outH;
static CGLContextObj context;
static BOOL protect=YES, baseline=NO;
static double start, total, worst, last;
static unsigned count, dropped;
static int64_t tick;

static void requireOK(BOOL ok, const char *what) {
    if(!ok) { fprintf(stderr,"Capture Lab stopped: %s\n",what); abort(); }
}
// The application synchronizes the request at startup and after processing UI input.
void lab_mode(int enabled) {
    requireOK([NSThread isMainThread],"main thread required");
    settle=3; retryCount=0; report=YES;
    if (@available(macOS 14.4, *)) {} else { requireOK(NO,"requires macOS 14.4 or later"); }
    fprintf(stderr,"MacLab 4.7 | protected layer handoff\n");
    baseline=!enabled;
    protect=YES; // only protected video layers exist in this build
    prevStart=maxGap=readMs=0;
    changed=allocs=reads=count=dropped=0;
    total=worst=last=0;
    fprintf(stderr,"MacLab | %s\n",baseline?"direct":"protected requested");
    if(baseline && cover) {
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        releasePrevious();
        [video removeFromSuperlayer];
        video=nil; hasSample=NO;
        [canvas removeFromSuperview]; canvas=nil;
        [cover removeFromSuperview];
        cover=nil;
        [CATransaction commit];
        if(pool){ CVPixelBufferPoolRelease(pool); pool=NULL; }
    }
}

int lab_begin(void *ptr, unsigned w, unsigned h) {
    @autoreleasepool {
        start=CACurrentMediaTime();
        if(!last) last=start;
        if(![NSThread isMainThread] || !w || !h || w>16384 || h>16384) return 0;
        NSView *host=(__bridge NSView *)ptr;
        if(prevStart && start-prevStart<1.0) maxGap=fmax(maxGap,(start-prevStart)*1000);
        prevStart=start;
        BOOL wasResizing=resizing;
        // A brief grace period also covers window managers without continuous AppKit flags.
        if(W && H && (w!=W || h!=H)) resizeUntil=start+0.095;
        resizing=host.inLiveResize || host.window.inLiveResize || start<resizeUntil;
        CGFloat scale=host.window.backingScaleFactor;
        requireOK(scale>0,"backing scale");
        NSRect px=[host convertRectToBacking:host.bounds];
        unsigned hw=(unsigned)llround(px.size.width), hh=(unsigned)llround(px.size.height);
        if(w!=W || h!=H || hw!=hostW || hh!=hostH || scale!=lastScale || wasResizing!=resizing){
            settle=3; report=YES; retryCount=0;
        }
        hostW=hw; hostH=hh; lastScale=scale; needsRetry=NO;
        if(w!=W || h!=H) changed++;
        if(baseline) { W=w; H=h; return 1; }
        if(!context) {
            context=CGLGetCurrentContext();
            fprintf(stderr,"GL %s\n",glGetString(GL_VERSION));
            glGenFramebuffers(1,&fbo);
            glGenRenderbuffers(1,&color);
            glGenFramebuffers(1,&flipFBO);
            glGenRenderbuffers(1,&flipColor);
            requireOK(flipFBO && flipColor,"flip target");
        }
        if(!cover){
            cover=[[LabView alloc] initWithFrame:host.bounds];
            cover.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;
            cover.wantsLayer=YES;
            [host addSubview:cover];
            [cover setNeedsDisplay:YES];
        }
        if(!context || context!=CGLGetCurrentContext() || !fbo || !color || cover.superview!=host) return 0;
        glBindFramebuffer(GL_FRAMEBUFFER,fbo);
        if(w!=W || h!=H) [cover setNeedsDisplay:YES];
        W=w; H=h;
        // Hysteresis avoids per-pixel GL reallocations during a drag.
        if(w>capW || h>capH || (!resizing && (capW>w+512 || capH>h+512))){
            capW=((resizing && capW>w)?capW:((w+255u)&~255u));
            capH=((resizing && capH>h)?capH:((h+255u)&~255u));
            allocs++;
            {
                glBindFramebuffer(GL_FRAMEBUFFER,flipFBO);
                glBindRenderbuffer(GL_RENDERBUFFER,flipColor);
                glRenderbufferStorage(GL_RENDERBUFFER,GL_RGBA8,capW,capH);
                glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,flipColor);
                requireOK(glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE,"flip FBO");
            }
            glBindFramebuffer(GL_FRAMEBUFFER,fbo);
            glBindRenderbuffer(GL_RENDERBUFFER,color);
            glRenderbufferStorage(GL_RENDERBUFFER,GL_RGBA8,capW,capH);
            glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,color);
            glBindRenderbuffer(GL_RENDERBUFFER,0);
        }
        [CATransaction begin]; [CATransaction setDisableActions:YES];
        outW=resizing?capW:W;
        outH=resizing?capH:H;
        promoteIfReady();
        // Never assign a different pixel size to a layer containing an earlier frame.
        if(!video || surfaceW!=outW || surfaceH!=outH || surfaceScale!=scale){
            // A fast second resize may need the just-presented surface as backing.
            if(previousCanvas && hasSample && firstFrame(video) && readySince>0 &&
               CACurrentMediaTime()-readySince>=0.017 && overlapSamples>=2) {
                releasePrevious();
                overlaps++;
            }
            if(video && !previousCanvas && hasSample && firstFrame(video)){
                previousCanvas=canvas; previousVideo=video; heldSince=CACurrentMediaTime();
            } else if(video){
                if(previousCanvas) { superseded++; readySince=0; overlapSamples=0; }
                [video removeFromSuperlayer];
                [canvas removeFromSuperview];
            }
            surfaceW=outW; surfaceH=outH; surfaceScale=scale; hasSample=NO;
            canvas=[[NSView alloc] initWithFrame:cover.bounds];
            canvas.wantsLayer=YES;
            canvas.autoresizingMask=NSViewMaxXMargin | (cover.isFlipped?NSViewMaxYMargin:NSViewMinYMargin);
            if(previousCanvas) [cover addSubview:canvas positioned:NSWindowAbove relativeTo:previousCanvas];
            else [cover addSubview:canvas];
            video=[AVSampleBufferDisplayLayer layer];
            video.preventsCapture=YES;
            video.videoGravity=AVLayerVideoGravityResize;
            [canvas.layer addSublayer:video];
        }
        cover.frame=host.bounds;
        cover.layer.masksToBounds=YES;
        // Only a submitted sample may change the bounds of the video.
        video.autoresizingMask=0;
        [CATransaction commit];
        if(!video || video.preventsCapture!=protect) return 0;
        requireOK(outW>=W && outH>=H && outW<=capW && outH<=capH,"surface size");
        GLint bound=0;
        glGetIntegerv(GL_FRAMEBUFFER_BINDING,&bound);
        return bound==(GLint)fbo && glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE && glGetError()==GL_NO_ERROR;
    }
}

static void submit(void) {
    // Ignore transient mismatches between winit and the AppKit backing store.
    if(resizing && (hostW!=W || hostH!=H) && !skipOnce) { stale++; skipOnce=YES; needsRetry=YES; return; }
    skipOnce=NO;
    AVSampleBufferVideoRenderer *renderer=video.sampleBufferRenderer;
    if(renderer.status==AVQueuedSampleBufferRenderingStatusFailed){
        NSLog(@"Renderer failed: %@",renderer.error); abort();
    }
    if(![renderer isReadyForMoreMediaData]){ dropped++; busy++; needsRetry=YES; report=YES; return; }
    CVPixelBufferRef pb=NULL;
    {
        if(!pool || poolW!=outW || poolH!=outH){
            if(pool) CVPixelBufferPoolRelease(pool);
            pool=NULL;
            NSDictionary *spec=@{(__bridge NSString *)kCVPixelBufferWidthKey:@(outW),
                (__bridge NSString *)kCVPixelBufferHeightKey:@(outH),
                (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA),
                (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey:@{}};
            requireOK(CVPixelBufferPoolCreate(NULL,NULL,(__bridge CFDictionaryRef)spec,&pool)==0,"pool");
            poolW=outW; poolH=outH;
        }
        requireOK(CVPixelBufferPoolCreatePixelBuffer(NULL,pool,&pb)==0,"pool buffer");
    }
    double readStart=CACurrentMediaTime();
    {
        glDisable(GL_SCISSOR_TEST);
        glBindFramebuffer(GL_DRAW_FRAMEBUFFER,flipFBO);
        if(outW!=W || outH!=H){
            glClearColor(.012,.094,.08,1);
            glClear(GL_COLOR_BUFFER_BIT);
        }
        glBlitFramebuffer(0,0,W,H,0,H,W,0,GL_COLOR_BUFFER_BIT,GL_NEAREST);
        glBindFramebuffer(GL_FRAMEBUFFER,flipFBO);
        requireOK(glGetError()==GL_NO_ERROR,"GPU flip");
    }
    requireOK(CVPixelBufferGetWidth(pb)==outW && CVPixelBufferGetHeight(pb)==outH,"pixel buffer dimensions");
    requireOK(CVPixelBufferLockBaseAddress(pb,0)==0,"lock");
    size_t stride=CVPixelBufferGetBytesPerRow(pb);
    unsigned char *base=CVPixelBufferGetBaseAddress(pb);
    requireOK(base && stride>=outW*4 && stride%4==0,"stride");
    GLint prior;
    glGetIntegerv(GL_PACK_ROW_LENGTH,&prior);
    glPixelStorei(GL_PACK_ROW_LENGTH,(GLint)(stride/4));
    glReadPixels(0,0,outW,outH,GL_BGRA,GL_UNSIGNED_BYTE,base);
    glPixelStorei(GL_PACK_ROW_LENGTH,prior);
    requireOK(glGetError()==GL_NO_ERROR,"glReadPixels");
    readMs+=(CACurrentMediaTime()-readStart)*1000; reads++;
    CVPixelBufferUnlockBaseAddress(pb,0);
    CMVideoFormatDescriptionRef desc=NULL;
    requireOK(CMVideoFormatDescriptionCreateForImageBuffer(NULL,pb,&desc)==0,"format");
    CMSampleTimingInfo timing={kCMTimeInvalid,CMTimeMake(++tick,600),kCMTimeInvalid};
    CMSampleBufferRef sample=NULL;
    requireOK(CMSampleBufferCreateReadyWithImageBuffer(NULL,pb,desc,&timing,&sample)==0,"sample");
    CFArrayRef arr=CMSampleBufferGetSampleAttachmentsArray(sample,true);
    requireOK(arr && CFArrayGetCount(arr)>0,"attachments");
    CFDictionarySetValue((CFMutableDictionaryRef)CFArrayGetValueAtIndex(arr,0),kCMSampleAttachmentKey_DisplayImmediately,kCFBooleanTrue);
    // Pair geometry and enqueue in the same transaction. AVFoundation still presents asynchronously.
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    video.contentsScale=lastScale;
    CGFloat cw=outW/lastScale, ch=outH/lastScale;
    NSRect b=cover.bounds;
    CGFloat y=cover.isFlipped?NSMinY(b):NSMaxY(b)-ch;
    NSRect target=NSMakeRect(NSMinX(b),y,cw,ch);
    if(!NSEqualRects(canvas.frame,target)) canvas.frame=target;
    CGRect full=CGRectMake(0,0,cw,ch);
    if(!CGRectEqualToRect(video.frame,full)){
        video.frame=full;
        canvasChanges++;
    }
    [renderer enqueueSampleBuffer:sample];
    hasSample=YES;
    if(previousCanvas) overlapSamples++;
    [CATransaction commit];
    if(resizing) updates++;
    if(tick==1) fprintf(stderr,"MacLab v4.7 | protected frame submitted (verify screenshot separately)\n");
    CFRelease(sample); CFRelease(desc); CVPixelBufferRelease(pb);
}

void lab_caption_language(int french) {
    requireOK([NSThread isMainThread],"caption update requires main thread");
    if(captionFrench==(french!=0)) return;
    captionFrench=french!=0;
    [cover setNeedsDisplay:YES];
}

void lab_attach(void *ptr) {
    requireOK([NSThread isMainThread] && ptr, "missing main view");
    labHost=(__bridge NSView *)ptr;
}

void lab_start(unsigned w, unsigned h) {
    NSView *host=labHost;
    requireOK(host && !baseline && !drawing && [NSThread isMainThread],"begin callback");
    requireOK(lab_begin((__bridge void *)host,w,h)==1,"offscreen framebuffer");
    drawing=YES;
    glDisable(GL_SCISSOR_TEST);
    glClearColor(.012,.094,.08,1);
    glClear(GL_COLOR_BUFFER_BIT);
}

int lab_finish(void) {
    requireOK(drawing && !baseline && [NSThread isMainThread],"end callback");
    drawing=NO;
    @autoreleasepool {
        if(!baseline){
            GLint bound=0;
            glGetIntegerv(GL_FRAMEBUFFER_BINDING,&bound);
            requireOK(bound==(GLint)fbo,"unexpected target");
            submit();
            glBindFramebuffer(GL_FRAMEBUFFER,0);
            glDisable(GL_SCISSOR_TEST);
            glClearColor(.012,.094,.08,1); glClear(GL_COLOR_BUFFER_BIT);
        }
        double now=CACurrentMediaTime(), ms=(now-start)*1000;
        total+=ms; count++; if(ms>worst) worst=ms;
        if(now-last>=3){
            GLint vp[4]; glGetIntegerv(GL_VIEWPORT,vp);
            fprintf(stderr,"%s %dx%d | %.1f paints/s | render+submit avg %.2f ms, max %.2f ms | skipped %u\n",
                baseline?"direct":protect?"protected":"control",vp[2],vp[3],count/(now-last),total/count,worst,dropped);
            fprintf(stderr,"  canvas %ux%u | resize %u | GL realloc %u | flip+read avg %.2f ms | max paint gap (<1s) %.2f ms\n",
                outW,outH,changed,allocs,reads?readMs/reads:0,maxGap);
            changed=allocs=reads=0; readMs=maxGap=0;
            last=now; count=dropped=0; total=worst=0;
        }
    }
    // Callback returns the delay until the next full redraw. Never switch to direct mode on a stall.
    promoteIfReady();
    if(previousCanvas) return 8;
    BOOL mismatch=hostW!=W || hostH!=H;
    if(!resizing && !mismatch && (outW!=W || outH!=H)) mismatch=YES;
    if(needsRetry || mismatch){
        if(++retryCount<=12) return 16;
    } else {
        retryCount=0;
        if(resizing) return 16;
        if(settle>0){ --settle; return settle==0?90:30; }
    }
    if(report){
        fprintf(stderr,"[resize47] view=%ux%u frame=%ux%u buffer=%ux%u scale=%.2f busy=%d mismatch=%d\n",
            hostW,hostH,W,H,outW,outH,(double)lastScale,(int)needsRetry,(int)mismatch);
        fprintf(stderr,"[resize47] live=%u stale=%u busy=%u canvasChanges=%u\n",updates,stale,busy,canvasChanges);
        fprintf(stderr,"[resize47] swaps=%u timeout=%u superseded=%u\n",swaps,expires,superseded);
        fprintf(stderr,"[resize47] rapid=%u maxHold=%.1f ms\n",overlaps,maxWaitMs);
        swaps=expires=superseded=overlaps=0; maxWaitMs=0;
        updates=stale=busy=canvasChanges=0;
        report=NO;
    }
    return 0;
}
MACLAB_END
cat > capture.rs <<'MACLAB_END'
//! Experimental, single-window macOS / Glow capture path, egui 0.38.1.
use eframe::{egui, egui_glow::CallbackFn};
use egui::{epaint::{ClippedShape, Primitive}, PaintCallback, Shape};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::sync::Arc;

unsafe extern "C" {
    fn lab_caption_language(french: i32);
    fn lab_attach(view: *mut core::ffi::c_void);
    fn lab_mode(enabled: i32);
    fn lab_start(w: u32, h: u32);
    fn lab_finish() -> i32;
}

pub(super) fn caption(language: crate::i18n::Language) {
    let french = matches!(language, crate::i18n::Language::French);
    // SAFETY: the UI thread passes only a language flag to the native cover.
    unsafe { lab_caption_language(i32::from(french)); }
}

struct Capture { active: bool }

fn boundary(ctx: egui::Context, rect: egui::Rect, first: bool) -> ClippedShape {
    let callback = CallbackFn::new(move |info, _| {
        // SAFETY: the pinned native Glow backend executes these on the main thread,
        // with a current GL context. The bridge checks that context and the weak view.
        unsafe {
            if first {
                let [w,h] = info.screen_size_px;
                lab_start(w,h);
            } else {
                let delay = lab_finish();
                if delay > 0 {
                    ctx.request_repaint_after(std::time::Duration::from_millis(delay as u64));
                }
            }
        }
    });
    ClippedShape::new(rect, Shape::Callback(PaintCallback { rect, callback: Arc::new(callback) }))
}

impl egui::Plugin for Capture {
    fn debug_name(&self) -> &'static str { "RustPass macOS capture experiment" }
    fn output_hook(&mut self, ctx: &egui::Context, out: &mut egui::FullOutput) {
        if !self.active { return; }
        let rect = ctx.viewport_rect();
        if !rect.is_positive() || ctx.viewport_id() != egui::ViewportId::ROOT {
            out.shapes.clear();
            return;
        }
        out.shapes.insert(0, boundary(ctx.clone(), rect, true));
        out.shapes.push(boundary(ctx.clone(), rect, false));
    }
}

// Exercise the real tessellator before opening the app. No OpenGL drawing here.
fn smoke_test() {
    let ctx = egui::Context::default();
    ctx.add_plugin(Capture { active: true });
    for active in [true, false, true] {
        ctx.plugin::<Capture>().lock().active = active;
        let out = ctx.run_ui(egui::RawInput::default(), |ui| {
            ui.label("Lab");
        });
        let primitives = ctx.tessellate(out.shapes, out.pixels_per_point);
        let mut markers = Vec::new();
        let mut meshes = 0;
        for (i,p) in primitives.iter().enumerate() {
            match &p.primitive {
                Primitive::Callback(c) => {
                    assert!(c.rect.is_positive() && c.callback.is::<CallbackFn>());
                    markers.push(i);
                }
                Primitive::Mesh(_) => meshes += 1,
                _ => {}
            }
        }
        assert!(meshes > 0);
        if active { assert_eq!(markers, vec![0,primitives.len()-1]); }
        else { assert!(markers.is_empty()); }
    }
    eprintln!("MacLab v4.7 | egui paint order OK (on / off / on)");
}

pub(super) fn install(cc: &eframe::CreationContext<'_>) {
    assert!(cc.gl.is_some(), "MacLab requires Glow");
    smoke_test();
    let RawWindowHandle::AppKit(handle) = cc.window_handle().expect("NSView").as_raw()
        else { panic!("macOS only"); };
    // SAFETY: called while the window is live. Native side retains only a weak reference.
    unsafe { lab_attach(handle.ns_view.as_ptr()); }
    cc.egui_ctx.add_plugin(Capture { active: true });
}

pub(super) fn set(ctx: &egui::Context, active: bool) {
    // SAFETY: called synchronously in the app event loop, before egui's output_hook.
    unsafe { lab_mode(i32::from(active)); }
    ctx.plugin::<Capture>().lock().active = active;
    ctx.request_repaint();
}
MACLAB_END
cat > native.rs <<'MACLAB_END'
use std::{env,process::Command};
fn build_capture_lab() {
    let out = env::var("OUT_DIR").unwrap();
    let obj = format!("{out}/bridge.o");
    assert!(Command::new("xcrun").args(["clang","-fobjc-arc","-O2","-Wno-deprecated-declarations","-c","bridge.m","-o",&obj]).status().unwrap().success());
    assert!(Command::new("xcrun").args(["libtool","-static","-o",&format!("{out}/libcapturelab.a"),&obj]).status().unwrap().success());
    println!("cargo:rerun-if-changed=bridge.m");
    println!("cargo:rustc-link-search=native={out}");
    println!("cargo:rustc-link-lib=static=capturelab");
    for f in ["AppKit","QuartzCore","AVFoundation","CoreVideo","CoreMedia","OpenGL","Foundation","CoreGraphics"] {
        println!("cargo:rustc-link-lib=framework={f}");
    }
}
MACLAB_END
cat > prepare.py <<'MACLAB_END'
"""Export the pinned RustPass test tree. Leave dependencies unmodified."""
import pathlib, shutil, subprocess
P=pathlib.Path

import sys, tempfile
REV="c5886775ed16e8771765d38fecd6d1e20b0725b7"
BASE=P(__file__).resolve().parent
def once(s, old, new):
    if s.count(old)!=1: raise ValueError("Unexpected source near "+old[:50])
    return s.replace(old,new)

def patch(app):
    def edit(path, fn):
        path=app/path
        path.write_text(fn(path.read_text()))
    edit("Cargo.toml",lambda s:once(s,"[dependencies]","[dependencies]\nraw-window-handle = \"0.6\""))
    shutil.copyfile(BASE/"capture.rs",app/"src/app/capture.rs")
    edit("src/app.rs",lambda s:once(once(s,"mod privacy;","mod privacy;\nmod capture;"),
        "        configure_fonts(&cc.egui_ctx);","        capture::install(cc);\n        configure_fonts(&cc.egui_ctx);"))
    edit("build.rs",lambda s:once(s,"fn main() {","fn main() {\n    build_capture_lab();")+"\n"+(BASE/"native.rs").read_text())
    shutil.copyfile(BASE/"bridge.m",app/"bridge.m")
    edit("src/app/privacy.rs",lambda s:once(s,
        "            ctx.send_viewport_cmd(egui::ViewportCommand::ContentProtected(enabled));",
        "            super::capture::set(ctx, enabled);"))
    edit("src/app.rs",lambda s:once(s,"        self.render_frame(ui);\n    }",
        "        self.render_frame(ui);\n        capture::caption(self.settings.language);\n        self.poll_privacy(ui.ctx());\n    }"))
    edit("src/app.rs",lambda s:once(s,"        let mut settings = AppSettings::load_for(cli_args.config.clone());",
        """        let mut settings = AppSettings::load_for(cli_args.config.clone());
        if cli_args.config.as_ref().is_some_and(|p| !p.exists()) {
            settings.screen_privacy = true;
        }"""))
    def appearance(s):
        for row in ["    Privacy,", "        (Page::Privacy, Icon::EyeOff, t.privacy_title),","                            Page::Privacy,"]:
            s=once(s,"\n"+row+"\n","\n")
        a=s.index("        }\n        Page::Privacy => {")
        b=s.index("        Page::Shortcuts =>",a)
        return s[:a]+"""            card_divider(ui, palette);
            switch(
                ui,
                &mut settings.screen_privacy,
                t.privacy_request,
                t.privacy_macos,
                palette,
            );
        }
"""+s[b:]
    edit("src/ui/appearance.rs",appearance)
    def labels(s):
        for old,new in [
            ("Request exclusion from screenshots and recordings","Protect against screen capture"),
            ("macOS may still include the entire window in screenshots and recordings, even when this is on.","This does not lock the vault. Some tools may still capture the window."),
            ("Demander l’exclusion des captures et des enregistrements","Protéger contre les captures d’écran"),
            ("Même si cette option est activée, macOS peut inclure toute la fenêtre dans les captures et les enregistrements.","Cette option ne verrouille pas le coffre. Certains outils peuvent encore capturer la fenêtre.")]:
            s=once(s,old,new)
        return s
    edit("src/i18n.rs",labels)
    edit("src/main.rs",lambda s:once(s,'.with_title("RustPass")','.with_title("RustPass — MacLab")'))
def main():
    work=BASE/"work"
    work.mkdir(exist_ok=True)
    app=work/"app"
    if app.exists():
        print("Reusing MacLab v4.7 | "+REV[:8])
        return
    candidates=[BASE.parent/'resize-46-c588677-r1/work/source.git',BASE.parent/'resize-45-c588677-r1/work/source.git',BASE.parent/'resize-44-c588677-r1/work/source.git',BASE.parent/'resize-43-c588677-r1/work/source.git',BASE.parent/'resize-42-c588677-r1/work/source.git',BASE.parent/'resize-41-c588677-r2/work/source.git']
    for arg in sys.argv[1:]:
        if arg:
            q=P(arg).expanduser()
            candidates.extend([q,q/'work/source.git',q/'source.git'])
    for q in (P.home()/'Downloads').glob('*MacLab*'):
        if q.is_dir():
            candidates.append(q/'work/source.git')
            candidates.extend(q.glob('*/work/source.git'))
    candidates.append(work/'source.git')
    def has_commit(q):
        return q.is_dir() and subprocess.run(['git','-C',str(q),'cat-file','-e',REV+'^{commit}'],
            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
    local=next((q for q in candidates if has_commit(q)),None)
    if local is None:
        local=work/'source.git'
        print('Pinned source missing locally. Fetching from tdslot/RustPass...',flush=True)
        if not local.exists():
            subprocess.check_call(['git','init','--bare',str(local)])
        url='https://github.com/tdslot/RustPass.git'
        if subprocess.call(['git','-C',str(local),'fetch','--no-tags','--depth=1',url,REV])!=0:
            subprocess.check_call(['git','-C',str(local),'fetch','--no-tags',url,'refs/heads/ui/screen-privacy'])
        if not has_commit(local): raise SystemExit("Could not verify the pinned source revision.")
    else:
        print("Found local commit "+REV[:8],flush=True)
    # Export only the pinned commit. No checkout or write in the user's repository.
    if not app.exists():
        tmp=P(tempfile.mkdtemp(prefix="stage-",dir=work))
        archive=tmp/"source.tar"
        subprocess.check_call(["git","-C",str(local),"archive","--format=tar","-o",str(archive),REV])
        src=tmp/"app"
        src.mkdir()
        subprocess.check_call(["tar","-xf",str(archive),"-C",str(src)])
        patch(src)
        src.rename(app)
        archive.unlink()
        tmp.rmdir()
    print("RustPass MacLab v4.7 | stock eframe | "+REV[:8]+" | experimental test build")
if __name__=="__main__":
    main()
MACLAB_END

python3 prepare.py "${1:-}" "$HOME/Documents/devops/RustPass-package-check" "$original"
export MACOSX_DEPLOYMENT_TARGET=14.0
export CARGO_TARGET_DIR="$root/target"
export CARGO_PROFILE_RELEASE_LTO=false
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
cargo build --manifest-path work/app/Cargo.toml --release --bin rustpass
echo "MacLab v4.7 | Use a disposable test vault only."
exec "$CARGO_TARGET_DIR/release/rustpass" --config "$root/work/resize47-settings.json"
