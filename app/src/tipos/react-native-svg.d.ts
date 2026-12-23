import 'react-native-svg';

// O fonte do Phosphor passa className ao Svg, e o react-native-svg não declara a prop.
declare module 'react-native-svg' {
  interface SvgProps {
    className?: string;
  }
}
