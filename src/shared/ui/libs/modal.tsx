"use client";

import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "@shared/lib/style-utils";

const openDialogs: HTMLElement[] = [];
let previousBodyOverflow = "";

type ModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onRestoreFocus?: () => void;
  withBackground?: boolean;
  className?: string;
  children?: React.ReactNode;
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  onRestoreFocus,
  withBackground = false,
  className,
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledby,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const onRestoreFocusRef = useRef(onRestoreFocus);

  useEffect(() => {
    onCloseRef.current = onClose;
    onRestoreFocusRef.current = onRestoreFocus;
  }, [onClose, onRestoreFocus]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return;

    const previousActiveElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    if (openDialogs.length === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    openDialogs.push(dialog);

    const isTopDialog = () => openDialogs.at(-1) === dialog;

    const focusableSelector =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    const getFocusableElements = (dialog: HTMLElement) =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(focusableSelector),
      ).filter(
        (element) =>
          element.tabIndex >= 0 && element.getClientRects().length > 0,
      );

    const focusFirstElement = () => {
      if (!isTopDialog()) return;

      const focusableElements = getFocusableElements(dialog);

      const firstElement = focusableElements[0] ?? dialog;
      firstElement.focus();
    };

    const timer = window.setTimeout(focusFirstElement, 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTopDialog() || e.defaultPrevented || e.isComposing) return;

      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();

        return;
      }

      if (e.key !== "Tab") {
        return;
      }

      const focusableElements = getFocusableElements(dialog);

      if (focusableElements.length === 0) {
        e.preventDefault();
        dialog.focus();

        return;
      }

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];
      const activeElement = document.activeElement;
      const boundary = e.shiftKey ? firstElement : lastElement;
      const direction = e.shiftKey
        ? Node.DOCUMENT_POSITION_FOLLOWING
        : Node.DOCUMENT_POSITION_PRECEDING;

      if (
        !activeElement ||
        !dialog.contains(activeElement) ||
        activeElement === boundary ||
        (activeElement.compareDocumentPosition(boundary) & direction) !== 0
      ) {
        e.preventDefault();
        (e.shiftKey ? lastElement : firstElement).focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", handleKeyDown);
      const wasTop = isTopDialog();
      openDialogs.splice(openDialogs.indexOf(dialog), 1);
      if (openDialogs.length === 0) {
        document.body.style.overflow = previousBodyOverflow;
      }
      if (wasTop) {
        const remainingDialog = openDialogs.at(-1);
        if (
          remainingDialog &&
          !remainingDialog.contains(previousActiveElement)
        ) {
          remainingDialog.focus();
        } else if (onRestoreFocusRef.current) {
          onRestoreFocusRef.current();
        } else {
          previousActiveElement?.focus();
        }
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className={cn(
        // Base styles
        "fixed inset-0 z-50",
        "flex items-center justify-center",
        "text-center",
        "transition-colors duration-[400ms]",
        // Background overlay
        withBackground && "bg-grey-2/50",
      )}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className={cn(
          "min-w-[21.875rem] min-h-20 max-h-[85%]",
          "bg-background-2 text-text-1",
          "rounded-[10px]",
          "shadow-[0_10px_20px_rgba(0,0,0,0.19),0_0px_6px_rgba(0,0,0,0.22)]",
          "transition-all duration-300",
          className,
        )}
        onClick={(e) => e.stopPropagation()}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
};

Modal.displayName = "Modal";

export { Modal };
