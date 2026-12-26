import { useNavigate } from 'react-router';

import { Box } from 'leather-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

import { GenericError } from '@app/components/generic-error/generic-error';

/* HACK -- Cat21: the page leads to no social network. */
const body = 'Sending bitcoin is temporarily disabled';
const title = 'Temporarily disabled';

export function SendBtcDisabled() {
  const navigate = useNavigate();

  return (
    <Box px={['unset', 'space.05']} py="space.04" textAlign="center" width="100%">
      <GenericError body={body} onClose={() => navigate(RouteUrls.SendCryptoAsset)} title={title} />
    </Box>
  );
}
