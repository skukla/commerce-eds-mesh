const giftMessageResolver = {
  gift_message_available: {
    selectionSet: '{ gift_message_available }',
    resolve: (root) => {
      if (root.gift_message_available === null || root.gift_message_available === undefined) {
        return null;
      }
      return String(root.gift_message_available);
    },
  },
};

const productTypes = [
  'SimpleProduct',
  'ConfigurableProduct',
  'BundleProduct',
  'DownloadableProduct',
  'GiftCardProduct',
  'GroupedProduct',
  'VirtualProduct',
];

const resolvers = {};
productTypes.forEach((type) => {
  resolvers[type] = giftMessageResolver;
});

module.exports = resolvers;
