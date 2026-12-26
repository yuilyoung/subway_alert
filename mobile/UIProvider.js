// Native appearance is isolated from the pure, testable design tokens.
const React=require('react');
const {useColorScheme}=require('react-native');
const {palettes,type,space,radius}=require('./src/uiTheme');
const Theme=React.createContext(null);
const stylesFor=dark=>Object.freeze({dark,c:palettes[dark?'dark':'light'],type,space,radius});
const schemes={light:stylesFor(false),dark:stylesFor(true)};
function useUI(){
 const system=useColorScheme();
 const mode=React.useContext(Theme);
 return schemes[mode || system]||schemes.light;
}
module.exports={palettes,type,space,radius,Theme,useUI};
