import { convertRolesToP3 } from '../src/color';
import * as roles from '../src/roles';

type ThemeVariant = {
  name: string;
  displayName: string;
  type: 'light' | 'dark';
  roles: roles.Roles;
};

// The expected variants are independent of the build script so omissions,
// swapped palettes and incorrect names in the published files are visible.
export const THEME_VARIANTS: ThemeVariant[] = [
  {
    name: 'pierre-dark',
    displayName: 'Pierre Dark',
    type: 'dark',
    roles: roles.dark,
  },
  {
    name: 'pierre-dark-soft',
    displayName: 'Pierre Dark Soft',
    type: 'dark',
    roles: roles.darkSoft,
  },
  {
    name: 'pierre-dark-protanopia-deuteranopia',
    displayName: 'Pierre Dark Protanopia & Deuteranopia',
    type: 'dark',
    roles: roles.protanDeutanDark,
  },
  {
    name: 'pierre-dark-tritanopia',
    displayName: 'Pierre Dark Tritanopia',
    type: 'dark',
    roles: roles.tritanopiaDark,
  },
  {
    name: 'pierre-dark-vibrant',
    displayName: 'Pierre Dark Vibrant',
    type: 'dark',
    roles: convertRolesToP3(roles.dark),
  },
  {
    name: 'pierre-light',
    displayName: 'Pierre Light',
    type: 'light',
    roles: roles.light,
  },
  {
    name: 'pierre-light-soft',
    displayName: 'Pierre Light Soft',
    type: 'light',
    roles: roles.lightSoft,
  },
  {
    name: 'pierre-light-protanopia-deuteranopia',
    displayName: 'Pierre Light Protanopia & Deuteranopia',
    type: 'light',
    roles: roles.protanDeutanLight,
  },
  {
    name: 'pierre-light-tritanopia',
    displayName: 'Pierre Light Tritanopia',
    type: 'light',
    roles: roles.tritanopiaLight,
  },
  {
    name: 'pierre-light-vibrant',
    displayName: 'Pierre Light Vibrant',
    type: 'light',
    roles: convertRolesToP3(roles.light),
  },
];
