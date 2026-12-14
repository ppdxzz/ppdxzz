// Safe SVGO config that compresses generated SVGs without breaking
// CSS @keyframes animations (github-snake), clipPath/gradient IDs, or viewBox.
export default {
  multipass: true,
  plugins: [
    'removeDoctype',
    'removeXMLProcInst',
    'removeComments',
    'removeMetadata',
    'removeEditorsNSData',
    'cleanupAttrs',
    {
      name: 'cleanupNumericValues',
      params: { floatPrecision: 2 },
    },
    'convertColors',
    'removeUselessDefs',
    'removeEmptyAttrs',
    'removeEmptyText',
    'removeEmptyContainers',
    {
      name: 'convertPathData',
      params: { floatPrecision: 2 },
    },
    {
      name: 'convertTransform',
      params: { floatPrecision: 2 },
    },
    'removeUnusedNS',
    'sortAttrs',
  ],
};
