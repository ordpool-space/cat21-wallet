import { type ReactNode, useState } from 'react';

import { motion, useAnimationControls } from 'framer-motion';
import { Box, Flex, VStack, styled } from 'leather-styles/jsx';

import { Approver, Button, CheckmarkIcon, Flag } from '@leather.io/ui';
import { delay } from '@leather.io/utils';

// HACK -- Cat21: see `isNotSaved`.
import { logger } from '@shared/logger';
import { closeWindow } from '@shared/utils';

import { useOnMount } from '@app/common/hooks/use-on-mount';
import { ErrorLabel } from '@app/components/error-label';
import { FaviconDisplayer } from '@app/components/favicon-displayer/favicon-displayer';
import { WalletName } from '@app/components/wallet-name';
import { ApproveButton } from '@app/features/shown-fee/approve-button';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';

interface ConnectAccountLayoutProps {
  banner?: ReactNode;
  requester: string;
  switchAccount: ReactNode;
  /* HACK -- Cat21: saves the connection. When it fails, the window stays and says so. Upstream:
  onBeforeAnimation?(): void; */
  onBeforeAnimation?(): void | Promise<void>;
  onUserApprovesGetAddresses(): void | Promise<void>;
  onClickRequestedByLink(): void;
  /* HACK -- Cat21: why this account cannot be connected, said beside the button that is off then. */
  notConnectable?: string | null;
  /* HACK -- Cat21: answers the site before "Deny" closes the window. */
  onUserDenies?(): Promise<void>;
  /* HACK -- Cat21: the account and the network that "Confirm" shares (`textOfShown`). */
  shown: string;
}
export function ConnectAccountLayout({
  banner,
  requester,
  switchAccount,
  onBeforeAnimation,
  onUserApprovesGetAddresses,
  onClickRequestedByLink,
  notConnectable = null,
  onUserDenies,
  shown,
}: ConnectAccountLayoutProps) {
  const originLogoAnimation = useAnimationControls();
  const contentDisappears = useAnimationControls();
  const checkmarkEnters = useAnimationControls();
  // HACK -- Cat21: see `onBeforeAnimation`.
  const [isApproved, setIsApproved] = useState(false);
  const [isNotSaved, setIsNotSaved] = useState(false);

  useOnMount(() => {
    // Force background, only visible when resized
    if (document.body && document.body.parentElement) {
      document.body.parentElement.style.background =
        'var(--leather-colors-ink-background-secondary)';
    }
  });

  async function userApprovesGetAddresses() {
    // HACK -- Cat21: see `onBeforeAnimation`.
    setIsApproved(true);
    setIsNotSaved(false);
    try {
      await onBeforeAnimation?.();
    } catch (error) {
      logger.error('A connection was not saved', { error: String(error) });
      setIsNotSaved(true);
      setIsApproved(false);
      return;
    }
    const yPos = window.innerHeight / 2 - 100;
    const xPos = Math.min(window.innerWidth / 2, 320) - 84;
    await contentDisappears.start({
      opacity: 0,
      transition: { duration: 0.4 },
      pointerEvents: 'none',
    });
    await originLogoAnimation.start({
      x: xPos,
      y: yPos,
      scale: 1.4,
      rotate: -20,
    });
    await checkmarkEnters.start({ scale: 0.5, dur: 0.32 });
    await delay(280);
    await onUserApprovesGetAddresses();
    await delay(280);
    await originLogoAnimation.start({
      scale: 0,
      opacity: 0,
      dur: 0.004,
    });
    closeWindow();
  }

  /* HACK -- Cat21: see `onUserDenies`. */
  async function userDenies() {
    await onUserDenies?.();
    closeWindow();
  }

  return (
    <Flex
      flexDir="column"
      minH="100vh"
      background="ink.background-secondary"
      boxShadow="0px 0px 2px 0px rgba(18, 16, 15, 0.08), 0px 4px 8px 0px rgba(18, 16, 15, 0.08), 0px 12px 24px 0px rgba(18, 16, 15, 0.08)"
    >
      {/* HACK -- Cat21: this wallet's name. Upstream:
      <Box mx="space.05" mt="space.05" height={18} width={86}>
        <LeatherLogomarkIcon height={18} width={86} />
      </Box> */}
      <Box mx="space.05" mt="space.05">
        <WalletName />
      </Box>
      <Flex zIndex={0}>
        <motion.div style={{ display: 'inline-block', zIndex: 1 }} animate={originLogoAnimation}>
          <Box mx="space.05" mt="space.05">
            <FaviconDisplayer requester={requester} />
          </Box>
          <motion.img
            animate={checkmarkEnters}
            style={{ position: 'absolute', zIndex: 1, top: '50%', left: '50%' }}
            initial={{ scale: 0 }}
            src="assets/illustrations/black-circle-checkmark.svg"
          />
        </motion.div>
      </Flex>
      {banner}
      <motion.div animate={contentDisappears} style={{ display: 'flex', flex: 1 }}>
        <Approver requester={requester} width="100%" mt="space.01">
          <Approver.Header
            title="Connect app"
            /* HACK -- Cat21: no "?" to a page of Leather. Upstream:
            info={
              <styled.a
                display="block"
                p="space.01"
                target="_blank"
                href="https://leather.io/guides/connect-dapps"
              >
                <QuestionCircleIcon variant="small" />
              </styled.a>
            }
            */
            onPressRequestedByLink={e => {
              e.preventDefault();
              onClickRequestedByLink();
            }}
          />
          <Approver.Section>
            <Approver.Subheader>With account</Approver.Subheader>
            <Box mb="space.03">{switchAccount}</Box>
          </Approver.Section>
          <Approver.Section>
            <Approver.Subheader>This app would like to</Approver.Subheader>
            <VStack gap="space.03" pb="space.03">
              {['View your balances and activity', 'Request approval for transactions'].map(
                text => (
                  <Flag key={text} img={<CheckmarkIcon variant="small" />} width="100%">
                    <styled.p textStyle="caption.01">{text}</styled.p>
                  </Flag>
                )
              )}
            </VStack>
          </Approver.Section>
          <Approver.Actions
            actions={[
              /* HACK -- Cat21: upstream: onClick={() => closeWindow()} */
              <Button key="cancel" variant="outline" onClick={() => void userDenies()}>
                Deny
              </Button>,
              // HACK -- Cat21: takes a deliberate press only. Upstream: a Button with
              // onClick={userApprovesGetAddresses}
              <ApproveButton
                key="confirm"
                shown={textOfShown([requester, shown])}
                onApprove={userApprovesGetAddresses}
                // HACK -- Cat21: see `notConnectable`.
                disabled={notConnectable !== null}
                aria-busy={isApproved}
                data-testid="get-addresses-approve-button"
              >
                Confirm
              </ApproveButton>,
            ]}
          >
            {/* HACK -- Cat21: why "Confirm" is off, or did nothing. Upstream has no children
                here. */}
            {notConnectable === null ? null : (
              <Box pb="space.03">
                <ErrorLabel data-testid="not-connectable">{notConnectable}</ErrorLabel>
              </Box>
            )}
            {isNotSaved && (
              <Box pb="space.03">
                <ErrorLabel data-testid="not-saved">
                  The connection could not be saved. Try again.
                </ErrorLabel>
              </Box>
            )}
          </Approver.Actions>
        </Approver>
      </motion.div>
    </Flex>
  );
}
