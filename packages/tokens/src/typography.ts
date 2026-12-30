function assertUnreachable(value: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(value)}`);
}

/* HACK -- Cat21: text uses the font of the system, in titles and text. */
const fontMap = {
  web: {
    firaCode: 'Fira Code',
    system: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  },
  mobile: {
    // please, remember to use PostScript name of the font on mobile
    // Ref: https://docs.expo.dev/develop/user-interface/fonts/#what-is-postscript-name-of-a-font
    firaCode: 'FiraCode-Retina',
    spaceMono: 'SpaceMono-Regular',
    // The name React Native gives the font of the system.
    system: 'System',
  },
};

// we might want to split up mobile into ios and android in the future.
type Platform = 'mobile' | 'web';

function getTextVariants({ platform }: { platform: Platform }) {
  const commonTitleStyles = {
    fontFamily: fontMap[platform].system,
    fontWeight: transformWeight(700),
  };

  const commonTextStyles = {
    fontFamily: fontMap[platform].system,
  };
  const webFontLigatures =
    platform === 'web'
      ? {
          fontVariantLigatures: 'none',
        }
      : {};

  const commonFiracodeStyles = {
    fontFamily: fontMap[platform].firaCode,
  };

  function transformSize<T extends number>(size: T) {
    switch (platform) {
      case 'web':
        return `${(size / 16).toFixed(4)}rem` as const;
      case 'mobile':
        return size;
      default:
        assertUnreachable(platform);
    }
  }

  function transformWeight<T extends number>(weight: T) {
    switch (platform) {
      case 'web':
        return weight;
      case 'mobile':
        return weight.toString();
      default:
        assertUnreachable(platform);
    }
  }

  const display01 = {
    ...commonTitleStyles,
    fontSize: transformSize(150),
    lineHeight: transformSize(120),
  };
  const display02 = {
    ...commonTitleStyles,
    fontSize: transformSize(48),
    lineHeight: transformSize(56),
  };
  const heading01 = {
    ...commonTextStyles,
    fontSize: transformSize(53),
    fontWeight: transformWeight(500),
    lineHeight: transformSize(60),
  };
  const heading02 = {
    ...commonTitleStyles,
    fontSize: transformSize(44),
    lineHeight: transformSize(44),
  };
  const heading03 = {
    ...commonTitleStyles,
    fontSize: transformSize(28),
    lineHeight: transformSize(34),
  };
  const heading04 = {
    ...commonTextStyles,
    fontSize: transformSize(26),
    fontWeight: transformWeight(500),
    lineHeight: transformSize(36),
  };
  const heading05 = {
    ...commonTextStyles,
    fontSize: transformSize(21),
    fontWeight: transformWeight(500),
    lineHeight: transformSize(28),
  };
  const label01 = {
    ...commonTextStyles,
    fontSize: transformSize(17),
    fontWeight: transformWeight(500),
    lineHeight: transformSize(24),
    letterSpacing: 0.16,
    ...webFontLigatures,
  };
  const label02 = {
    ...commonTextStyles,
    fontSize: transformSize(15),
    fontWeight: transformWeight(500),
    lineHeight: transformSize(20),
    ...webFontLigatures,
  };
  const label03 = {
    ...commonTextStyles,
    fontSize: transformSize(13),
    fontWeight: transformWeight(500),
    lineHeight: transformSize(16),
    ...webFontLigatures,
  };
  const body01 = {
    ...commonTextStyles,
    fontSize: transformSize(17),
    fontWeight: transformWeight(400),
    lineHeight: transformSize(24),
    ...webFontLigatures,
  };
  const body02 = {
    ...commonTextStyles,
    fontSize: transformSize(15),
    fontWeight: transformWeight(400),
    lineHeight: transformSize(20),
    ...webFontLigatures,
  };
  const caption01 = {
    ...commonTextStyles,
    fontSize: transformSize(13),
    fontWeight: transformWeight(400),
    lineHeight: transformSize(20),
    ...webFontLigatures,
  };

  const code = {
    ...commonFiracodeStyles,
    fontSize: transformSize(13),
    lineHeight: transformSize(18),
    fontWeight: transformWeight(400),
  };

  const address = {
    ...commonFiracodeStyles,
    fontSize: transformSize(14),
    lineHeight: transformSize(24),
    fontWeight: transformWeight(500),
  };

  const textVariants = {
    display01,
    display02,
    heading01,
    heading02,
    heading03,
    heading04,
    heading05,
    label01,
    label02,
    label03,
    body01,
    body02,
    caption01,
    code,
    address,
    defaults: body01,
  };

  return textVariants;
}

export function getWebTextVariants() {
  const textVariants = getTextVariants({ platform: 'web' });

  return {
    'display.01': {
      description: 'display.01',
      value: textVariants.display01,
    },
    'display.02': {
      description: 'display.02',
      value: textVariants.display02,
    },

    'heading.01': {
      description: 'heading.01',
      value: textVariants.heading01,
    },
    'heading.02': {
      description: 'heading.02',
      value: textVariants.heading02,
    },
    'heading.03': {
      description: 'heading.03',
      value: textVariants.heading03,
    },
    'heading.04': {
      description: 'heading.04',
      value: textVariants.heading04,
    },
    'heading.05': {
      description: 'heading.05',
      value: textVariants.heading05,
    },

    'label.01': {
      description: 'label.01',
      value: textVariants.label01,
    },
    'label.02': {
      description: 'label.02',
      value: textVariants.label02,
    },
    'label.03': {
      description: 'label.03',
      value: textVariants.label03,
    },

    'body.01': {
      description: 'body.01',
      value: textVariants.body01,
    },
    'body.02': {
      description: 'body.02',
      value: textVariants.body02,
    },

    'caption.01': {
      description: 'caption.01',
      value: textVariants.caption01,
    },

    code: {
      description: 'code',
      value: textVariants.code,
    },

    address: {
      description: 'address',
      value: textVariants.address,
    },
  } as const;
}

export function getMobileTextVariants() {
  return getTextVariants({ platform: 'mobile' });
}
