'use client';

import { createPortal } from 'react-dom';

import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface FloatingScrollBarState {
  visible: boolean;
  left: number;
  width: number;
  scrollWidth: number;
}

/**
 * Coordinates bi-directional horizontal scroll state between a wide table container
 * and a floating scrollbar docked above the bottom StatusBar footer.
 */
export function useFloatingHorizontalScroll(
  enabled: boolean,
  refreshKey?: string | number
) {
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const isSyncingRef = useRef(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [barInfo, setBarInfo] = useState<FloatingScrollBarState>({
    visible: false,
    left: 0,
    width: 0,
    scrollWidth: 0,
  });

  const updateFloatingScroll = useCallback(() => {
    const tableEl = tableScrollRef.current;
    if (!enabled || !tableEl) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      setBarInfo((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const { scrollLeft, scrollWidth, clientWidth } = tableEl;
    const maxScroll = Math.max(0, scrollWidth - clientWidth);
    const hasOverflow = maxScroll > 10;

    setCanScrollLeft(scrollLeft > 8);
    setCanScrollRight(hasOverflow && scrollLeft < maxScroll - 8);

    const rect = tableEl.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const mainBottom = document.getElementById('main-content')?.getBoundingClientRect().bottom;
    const anchorBottom = mainBottom ?? viewportHeight - 24;
    // Show floating scrollbar only while the table's bottom edge is below the StatusBar dock line
    const isTableOnScreen = rect.bottom > anchorBottom + 2 && rect.top < anchorBottom - 36;

    if (!isTableOnScreen || !hasOverflow) {
      setBarInfo((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const left = Math.max(16, rect.left);
    const width = Math.max(300, Math.min(rect.width, viewportWidth - left - 16));

    setBarInfo((prev) =>
      prev.visible &&
      Math.abs(prev.left - left) < 1 &&
      Math.abs(prev.width - width) < 1 &&
      prev.scrollWidth === scrollWidth
        ? prev
        : { visible: true, left, width, scrollWidth }
    );

    if (
      bottomScrollRef.current &&
      !isSyncingRef.current &&
      Math.abs(bottomScrollRef.current.scrollLeft - scrollLeft) > 2
    ) {
      isSyncingRef.current = true;
      bottomScrollRef.current.scrollLeft = scrollLeft;
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    }
  }, [enabled]);

  // Align newly mounted bottom scrollbar to the table's current horizontal scroll offset.
  useEffect(() => {
    if (barInfo.visible && bottomScrollRef.current && tableScrollRef.current) {
      bottomScrollRef.current.scrollLeft = tableScrollRef.current.scrollLeft;
    }
  }, [barInfo.visible]);

  const handleBottomScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (isSyncingRef.current) return;
      const nextScrollLeft = e.currentTarget.scrollLeft;
      if (tableScrollRef.current) {
        isSyncingRef.current = true;
        tableScrollRef.current.scrollLeft = nextScrollLeft;
        requestAnimationFrame(() => {
          isSyncingRef.current = false;
        });
      }
      updateFloatingScroll();
    },
    [updateFloatingScroll]
  );

  const handleTableScroll = useCallback(() => {
    if (isSyncingRef.current) return;
    if (tableScrollRef.current && bottomScrollRef.current) {
      isSyncingRef.current = true;
      bottomScrollRef.current.scrollLeft = tableScrollRef.current.scrollLeft;
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    }
    updateFloatingScroll();
  }, [updateFloatingScroll]);

  useEffect(() => {
    const initialRaf = requestAnimationFrame(updateFloatingScroll);
    const timer1 = setTimeout(updateFloatingScroll, 80);
    const timer2 = setTimeout(updateFloatingScroll, 300);

    const tableEl = tableScrollRef.current;
    const mainContentEl = document.getElementById('main-content');

    let rafId = 0;
    const handleScrollOrResize = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        updateFloatingScroll();
      });
    };

    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, { passive: true });
    if (tableEl) {
      tableEl.addEventListener('scroll', handleScrollOrResize, { passive: true });
    }
    if (mainContentEl) {
      mainContentEl.addEventListener('scroll', handleScrollOrResize, { passive: true });
    }

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(handleScrollOrResize);
      if (mainContentEl) ro.observe(mainContentEl);
      if (tableEl) ro.observe(tableEl);
      if (tableEl?.firstElementChild) ro.observe(tableEl.firstElementChild);
    }

    return () => {
      cancelAnimationFrame(initialRaf);
      clearTimeout(timer1);
      clearTimeout(timer2);
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize);
      if (tableEl) {
        tableEl.removeEventListener('scroll', handleScrollOrResize);
      }
      if (mainContentEl) {
        mainContentEl.removeEventListener('scroll', handleScrollOrResize);
      }
      if (ro) ro.disconnect();
    };
  }, [enabled, refreshKey, updateFloatingScroll]);

  const scrollRight = useCallback(() => {
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollBy({ left: 350, behavior: 'smooth' });
      setTimeout(updateFloatingScroll, 80);
      setTimeout(updateFloatingScroll, 220);
      setTimeout(updateFloatingScroll, 400);
    }
  }, [updateFloatingScroll]);

  const scrollLeft = useCallback(() => {
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollBy({ left: -350, behavior: 'smooth' });
      setTimeout(updateFloatingScroll, 80);
      setTimeout(updateFloatingScroll, 220);
      setTimeout(updateFloatingScroll, 400);
    }
  }, [updateFloatingScroll]);

  return {
    tableScrollRef,
    bottomScrollRef,
    canScrollLeft,
    canScrollRight,
    barInfo,
    scrollLeft,
    scrollRight,
    handleTableScroll,
    handleBottomScroll,
  };
}

interface FloatingTableScrollbarProps {
  barInfo: FloatingScrollBarState;
  bottomScrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll: (e: React.UIEvent<HTMLDivElement>) => void;
}

/**
 * Floating horizontal scrollbar docked directly above the bottom StatusBar footer.
 */
export function FloatingTableScrollbar({
  barInfo,
  bottomScrollRef,
  onScroll,
}: FloatingTableScrollbarProps) {
  const [dockTop, setDockTop] = useState<number | null>(null);

  useEffect(() => {
    const updateDockTop = () => {
      const mainEl = document.getElementById('main-content');
      const viewportH = document.documentElement.clientHeight || window.innerHeight;
      const nextTop = mainEl ? Math.ceil(mainEl.getBoundingClientRect().bottom) : viewportH - 24;
      setDockTop((prev) => (prev === nextTop ? prev : nextTop));
    };

    updateDockTop();
    window.addEventListener('resize', updateDockTop);
    const mainEl = document.getElementById('main-content');
    let ro: ResizeObserver | undefined;
    if (mainEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateDockTop);
      ro.observe(mainEl);
    }

    return () => {
      window.removeEventListener('resize', updateDockTop);
      ro?.disconnect();
    };
  }, [barInfo.visible]);

  if (!barInfo.visible || typeof document === 'undefined') return null;

  const fallbackTop = (document.documentElement.clientHeight || window.innerHeight) - 24;
  const resolvedTop = dockTop ?? fallbackTop;

  return createPortal(
    <div
      style={{
        position: 'fixed',
        top: `${resolvedTop}px`,
        left: `${barInfo.left}px`,
        width: `${barInfo.width}px`,
        transform: 'translateY(-100%)',
        zIndex: 40,
      }}
      className="select-none"
    >
      <div className="bg-white/95 backdrop-blur-md border border-b-0 border-gray-300 shadow-[0_-2px_10px_-3px_rgba(0,0,0,0.12)] rounded-t-md px-1 py-0 flex items-center leading-none">
        <div
          ref={bottomScrollRef}
          onScroll={onScroll}
          className="w-full overflow-x-auto cursor-pointer floating-slim-scrollbar"
          title="Drag to scroll columns horizontally"
        >
          <div style={{ width: `${barInfo.scrollWidth}px`, height: '1px' }} />
        </div>
      </div>
    </div>,
    document.body
  );
}
