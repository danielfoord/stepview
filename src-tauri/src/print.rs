//! Printing a page that the frontend made as a PDF, with the system's dialog.

use crate::export::{received, PDF_MAGIC};
use tauri::ipc::Request;

/// Shows the print dialog. The body is as for [`crate::export::export_pdf`];
/// the name is that of the print job.
#[tauri::command]
pub async fn print_pdf(window: tauri::WebviewWindow, request: Request<'_>) -> Result<(), String> {
    let (name, pdf) = received(&request, PDF_MAGIC)?;
    show(window, name, pdf).await
}

#[cfg(not(target_os = "macos"))]
async fn show(_: tauri::WebviewWindow, _: String, _: Vec<u8>) -> Result<(), String> {
    Err("Save the PDF and print that.".into())
}

#[cfg(target_os = "macos")]
async fn show(window: tauri::WebviewWindow, name: String, pdf: Vec<u8>) -> Result<(), String> {
    let (send, receive) = std::sync::mpsc::channel();
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = send.send(mac::show(&owner, &name, &pdf));
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || receive.recv().map_err(|e| e.to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
pub mod mac {
    use objc2::rc::Retained;
    use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSAffineTransformNSAppKitAdditions, NSPaperOrientation, NSPrintInfo, NSPrintOperation, NSView, NSWindow};
    use objc2_foundation::{NSAffineTransform, NSCopying, NSData, NSInteger, NSPoint, NSRange, NSRangePointer, NSRect, NSSize, NSString};
    use objc2_pdf_kit::{PDFDisplayBox, PDFDocument};

    struct Pages {
        document: Retained<PDFDocument>,
        count: usize,
        size: NSSize,
    }

    define_class!(
        // The pages above each other, each as large as the paper. PDFKit's own print
        // operation centres them in what the printer can reach, which is rarely in
        // the middle of the paper.
        #[unsafe(super(NSView))]
        #[thread_kind = MainThreadOnly]
        #[name = "StepViewPages"]
        #[ivars = Pages]
        struct PagesView;

        impl PagesView {
            #[unsafe(method(isFlipped))]
            fn is_flipped(&self) -> bool {
                true
            }

            #[unsafe(method(knowsPageRange:))]
            fn knows_page_range(&self, range: NSRangePointer) -> bool {
                // SAFETY: AppKit passes a place for the answer.
                unsafe { *range = NSRange::new(1, self.ivars().count) };
                true
            }

            #[unsafe(method(rectForPage:))]
            fn rect_for_page(&self, page: NSInteger) -> NSRect {
                let size = self.ivars().size;
                NSRect::new(NSPoint::new(0.0, (page - 1) as f64 * size.height), size)
            }

            /// The corner of the paper, not of what the printer can reach.
            #[unsafe(method(locationOfPrintRect:))]
            fn location_of_print_rect(&self, _: NSRect) -> NSPoint {
                NSPoint::ZERO
            }

            #[unsafe(method(drawRect:))]
            fn draw_rect(&self, dirty: NSRect) {
                let Pages { document, count, size } = self.ivars();
                for i in 0..*count {
                    let top = i as f64 * size.height;
                    if top + size.height <= dirty.origin.y + 0.5 || top >= dirty.origin.y + dirty.size.height - 0.5 {
                        continue;
                    }
                    // PDFs have their origin at the bottom.
                    let place = NSAffineTransform::transform();
                    place.translateXBy_yBy(0.0, top + size.height);
                    place.scaleXBy_yBy(1.0, -1.0);
                    place.concat();
                    #[allow(deprecated)] // the other one needs another crate
                    unsafe {
                        if let Some(page) = document.pageAtIndex(i) {
                            page.drawWithBox(PDFDisplayBox::MediaBox);
                        }
                    }
                    place.invert();
                    place.concat();
                }
            }
        }
    );

    /// Prints the PDF at its own size, on its own paper.
    pub fn operation(pdf: &[u8], main: MainThreadMarker) -> Option<Retained<NSPrintOperation>> {
        let document = unsafe { PDFDocument::initWithData(PDFDocument::alloc(), &NSData::with_bytes(pdf)) }?;
        let size = unsafe { document.pageAtIndex(0)?.boundsForBox(PDFDisplayBox::MediaBox) }.size;
        let count = unsafe { document.pageCount() };
        // A copy, so that this doesn't change what the next one starts with.
        let info = NSPrintInfo::sharedPrintInfo().copy();
        info.setPaperSize(size);
        info.setOrientation(if size.width > size.height { NSPaperOrientation::Landscape } else { NSPaperOrientation::Portrait });
        info.setLeftMargin(0.0);
        info.setRightMargin(0.0);
        info.setTopMargin(0.0);
        info.setBottomMargin(0.0);
        info.setHorizontallyCentered(false);
        info.setVerticallyCentered(false);
        let view = PagesView::alloc(main).set_ivars(Pages { document, count, size });
        let frame = NSRect::new(NSPoint::ZERO, NSSize::new(size.width, size.height * count as f64));
        // SAFETY: the designated initialiser of NSView.
        let view: Retained<PagesView> = unsafe { msg_send![super(view), initWithFrame: frame] };
        Some(NSPrintOperation::printOperationWithView_printInfo(&view, &info))
    }

    pub(super) fn show(window: &tauri::WebviewWindow, name: &str, pdf: &[u8]) -> Result<(), String> {
        let main = MainThreadMarker::new().ok_or("Printing needs the main thread.")?;
        let window = window.ns_window().map_err(|e| e.to_string())?.cast::<NSWindow>();
        // SAFETY: Tauri's pointer is to the window, which is open.
        let window = unsafe { window.as_ref() }.ok_or("The window is gone.")?;
        open_sheet(window, name, pdf, main)
    }

    /// Opens the dialog as a sheet of the window, and returns while it is open.
    pub fn open_sheet(window: &NSWindow, name: &str, pdf: &[u8], main: MainThreadMarker) -> Result<(), String> {
        let operation = operation(pdf, main).ok_or("The system can't print this.")?;
        // Also the name it suggests for a PDF, to which it adds the extension.
        operation.setJobTitle(Some(&NSString::from_str(name.strip_suffix(".pdf").unwrap_or(name))));
        // SAFETY: there is no delegate to call.
        unsafe { operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(window, None, None, std::ptr::null_mut()) };
        Ok(())
    }
}
