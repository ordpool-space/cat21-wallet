import { Stack, styled } from 'leather-styles/jsx';

import { HashDrawer } from './hash-drawer';

// HACK -- Cat21: every character a text can break a line with. Upstream: /\r?\n/
const lineBreak = /\r\n|[\n\r\u2028\u2029]/u;

interface MessageBoxProps {
  message: string;
  hash?: string;
}
export function MessagePreviewBox({ message, hash }: MessageBoxProps) {
  return (
    <Stack
      bg="ink.background-primary"
      border="active"
      borderRadius="sm"
      pb={hash ? 'space.02' : 0}
      width="100%"
      maxWidth="popupMaxWidth"
    >
      <Stack
        bg="ink.background-primary"
        borderRadius="lg"
        gap="space.02"
        px="space.05"
        py="space.05"
        overflowX="auto"
      >
        {message.split(lineBreak).map((line, index) => (
          // HACK -- Cat21: a word longer than the box goes on in the next line, spaces show as
          // they are in the message, and an empty line has the height of a line.
          <styled.span
            key={`${line}_${index}`}
            textStyle="label.01"
            overflowWrap="anywhere"
            whiteSpace="pre-wrap"
          >
            {line || '\n'}
          </styled.span>
        ))}
      </Stack>
      {hash ? <HashDrawer hash={hash} /> : null}
    </Stack>
  );
}
