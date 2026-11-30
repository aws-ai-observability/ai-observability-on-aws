// Adds the `custom-siteViews` navbar item (total page views) to the theme's navbar item types.
import ComponentTypes from '@theme-original/NavbarItem/ComponentTypes';
import SiteViewsNavbarItem from '@site/src/components/SiteViews/NavbarItem';

export default {
  ...ComponentTypes,
  'custom-siteViews': SiteViewsNavbarItem,
};
