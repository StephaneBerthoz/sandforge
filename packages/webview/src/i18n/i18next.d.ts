import 'i18next';

/*
 * The catalogues are not declared to i18next's types: a key is any string, so
 * the compiler cannot tell which variables it takes, and `t` would refuse every
 * helper that hands it options that may be left out.
 */
declare module 'i18next' {
  interface CustomTypeOptions {
    strictInterpolationChecks: false;
  }
}
