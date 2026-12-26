import { ReactNode, useEffect, useRef, useState } from 'react';

import { css } from 'leather-styles/css';
import { Flex, styled } from 'leather-styles/jsx';

import {
  ApproverActionAnimation,
  ApproverActionsAnimationContainer,
} from '../animations/approver-animation.web';
import { useApproverContext, useRegisterApproverChild } from '../approver-context.shared';

/* HACK -- Cat21: the room for lines above the bar, below which the bar scrolls with them. */
const leastRoomAboveBar = 160;

const stretchChildrenStyles = css({ '& > *': { flex: 1 } });

interface ApproverActionsProps {
  actions: React.ReactNode[];
  children?: ReactNode;
}
export function ApproverActions({ children, actions }: ApproverActionsProps) {
  useRegisterApproverChild('actions');
  const { setActionBarHeight } = useApproverContext();

  const ref = useRef<HTMLDivElement>(null);

  /* HACK -- Cat21: a bar too high for its window comes after the lines, so that every line and
     every button can be reached. It goes back to the edge with another window only: a sentence
     that leaves the bar does not move it. */
  const [height, setHeight] = useState(0);
  const [isAfterLines, setIsAfterLines] = useState(false);

  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(entries => {
      const rect = entries[0].contentRect;
      /* HACK -- Cat21: Upstream:
      setActionBarHeight(rect.height);
      */
      setHeight(rect.height);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
    /* HACK -- Cat21: Upstream:
  }, [setActionBarHeight]);
  */
  }, []);

  useEffect(() => {
    function isTooHigh() {
      return height + leastRoomAboveBar > window.innerHeight;
    }
    function onWindowResize() {
      setIsAfterLines(isTooHigh());
    }
    setIsAfterLines(now => now || isTooHigh());
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [height]);

  // The page keeps no room for a bar that stands in it.
  useEffect(
    () => setActionBarHeight(isAfterLines ? 0 : height),
    [height, isAfterLines, setActionBarHeight]
  );

  return (
    <styled.footer
      ref={ref}
      pos="fixed"
      // HACK -- Cat21: see above.
      style={isAfterLines ? { position: 'static' } : undefined}
      bottom={0}
      width="100%"
      maxW="640px"
      className="skip-animation"
      borderTop="1px solid"
      borderColor="ink.border-default"
    >
      <ApproverActionsAnimationContainer>
        <styled.div background="ink.background-primary" p="space.05">
          {children}
          {/* HACK -- Cat21: buttons that do not fit beside each other stand below each other, the
              last one on top: it does not come to where the first one was. Upstream:
          <Flex width="100%" gap="space.04" className={stretchChildrenStyles}> */}
          <Flex
            width="100%"
            flexWrap="wrap-reverse"
            gap="space.04"
            className={stretchChildrenStyles}
          >
            {actions.map((action, index) => (
              <ApproverActionAnimation key={index} index={index}>
                {action}
              </ApproverActionAnimation>
            ))}
          </Flex>
        </styled.div>
      </ApproverActionsAnimationContainer>
    </styled.footer>
  );
}
