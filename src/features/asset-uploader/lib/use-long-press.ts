"use client";

import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useEffect, useRef, useState } from "react";

const DEFAULT_HOLD_DURATION = 500;

interface UseLongPressOptions {
  onLongPress: () => void;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
  delay?: number;
}

export function useLongPress({
  onLongPress,
  onClick,
  delay = DEFAULT_HOLD_DURATION,
}: UseLongPressOptions) {
  const timerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const [isPressing, setIsPressing] = useState(false);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const clear = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    setIsPressing(false);
  };

  return {
    isPressing,
    bind: {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0) {
          return;
        }

        longPressTriggeredRef.current = false;
        setIsPressing(true);
        timerRef.current = window.setTimeout(() => {
          longPressTriggeredRef.current = true;
          setIsPressing(false);
          onLongPress();
        }, delay);
      },
      onPointerUp: clear,
      onPointerLeave: clear,
      onPointerCancel: clear,
      onClick: (event: ReactMouseEvent<HTMLElement>) => {
        const wasLongPress = longPressTriggeredRef.current;
        longPressTriggeredRef.current = false;
        if (event.detail === 0 || !wasLongPress) onClick(event);
      },
    },
  };
}
