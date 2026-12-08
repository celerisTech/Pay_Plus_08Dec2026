import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export function useEscapeKey(onEscape?: () => void) {
  const router = useRouter();

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.keyCode === 27) {
        // Prevent default behavior to ensure Escape works everywhere
        event.preventDefault();
        
        if (onEscape) {
          onEscape();
        } else {
          router.back();
        }
      }
    };

    // Use capture phase to ensure this handler runs first
    window.addEventListener('keydown', handleEscape, true);

    return () => {
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [router, onEscape]);
}
