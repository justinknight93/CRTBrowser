// Color themes for the browser UI. Each theme is a palette of CSS custom
// properties that style.css draws everything from; apply() sets them on <html>
// as inline variables (plus a data-theme attribute and color-scheme, so native
// form controls and scrollbars follow too). The :root block in style.css
// duplicates the "dark" palette so the window looks right before any script
// runs. To add a theme, copy an entry and change the colors.
(function () {
  const THEMES = [
    {
      id: 'dark', name: 'Dark (default)', light: false,
      vars: {
        'bg': '#161616', 'panel': '#232323', 'raised': '#2c2c2c', 'border': '#383838',
        'text': '#e4e4e4', 'muted': '#8d8d8d', 'focus': '#7a9cc6', 'accent': '#9a9a9a',
        'switch-off': '#444444', 'switch-knob': '#dddddd', 'star': '#e8c14a', 'badge': '#b33a3a',
      },
    },
    {
      id: 'light', name: 'Light', light: true,
      vars: {
        'bg': '#f4f4f2', 'panel': '#ffffff', 'raised': '#e8e8e6', 'border': '#d4d4d1',
        'text': '#212121', 'muted': '#6f6f6f', 'focus': '#2f6fb3', 'accent': '#8a8a8a',
        'switch-off': '#ccccca', 'switch-knob': '#ffffff', 'star': '#c99700', 'badge': '#c94040',
      },
    },
    {
      id: 'solarized-dark', name: 'Solarized Dark', light: false,
      vars: {
        'bg': '#002b36', 'panel': '#073642', 'raised': '#0d3d49', 'border': '#124550',
        'text': '#93a1a1', 'muted': '#586e75', 'focus': '#268bd2', 'accent': '#657b83',
        'switch-off': '#10404b', 'switch-knob': '#93a1a1', 'star': '#b58900', 'badge': '#dc322f',
      },
    },
    {
      id: 'solarized-light', name: 'Solarized Light', light: true,
      vars: {
        'bg': '#fdf6e3', 'panel': '#eee8d5', 'raised': '#e5deca', 'border': '#d8cfb2',
        'text': '#586e75', 'muted': '#8a9da2', 'focus': '#268bd2', 'accent': '#839496',
        'switch-off': '#d0c6a8', 'switch-knob': '#fdf6e3', 'star': '#b58900', 'badge': '#dc322f',
      },
    },
    {
      id: 'dracula', name: 'Dracula', light: false,
      vars: {
        'bg': '#21222c', 'panel': '#282a36', 'raised': '#343746', 'border': '#3a3d4d',
        'text': '#f8f8f2', 'muted': '#6272a4', 'focus': '#bd93f9', 'accent': '#6272a4',
        'switch-off': '#44475a', 'switch-knob': '#f8f8f2', 'star': '#f1fa8c', 'badge': '#ff5555',
      },
    },
    {
      id: 'nord', name: 'Nord', light: false,
      vars: {
        'bg': '#2e3440', 'panel': '#3b4252', 'raised': '#434c5e', 'border': '#4c566a',
        'text': '#eceff4', 'muted': '#8899ad', 'focus': '#88c0d0', 'accent': '#81a1c1',
        'switch-off': '#464f60', 'switch-knob': '#eceff4', 'star': '#ebcb8b', 'badge': '#bf616a',
      },
    },
    {
      id: 'monokai', name: 'Monokai', light: false,
      vars: {
        'bg': '#272822', 'panel': '#2f302a', 'raised': '#3a3b33', 'border': '#45463d',
        'text': '#f8f8f2', 'muted': '#75715e', 'focus': '#66d9ef', 'accent': '#75715e',
        'switch-off': '#45463d', 'switch-knob': '#f8f8f2', 'star': '#e6db74', 'badge': '#f92672',
      },
    },
    {
      id: 'gruvbox', name: 'Gruvbox Dark', light: false,
      vars: {
        'bg': '#282828', 'panel': '#3c3836', 'raised': '#48423e', 'border': '#504945',
        'text': '#ebdbb2', 'muted': '#a89984', 'focus': '#83a598', 'accent': '#a89984',
        'switch-off': '#504945', 'switch-knob': '#ebdbb2', 'star': '#fabd2f', 'badge': '#fb4934',
      },
    },
    {
      id: 'one-dark', name: 'One Dark', light: false,
      vars: {
        'bg': '#21252b', 'panel': '#282c34', 'raised': '#2f353e', 'border': '#3b4049',
        'text': '#abb2bf', 'muted': '#5c6370', 'focus': '#61afef', 'accent': '#5c6370',
        'switch-off': '#3b4049', 'switch-knob': '#d7dae0', 'star': '#e5c07b', 'badge': '#e06c75',
      },
    },
  ];

  const get = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
  const has = (id) => THEMES.some((t) => t.id === id);

  function apply(id) {
    const t = get(id);
    const root = document.documentElement;
    root.dataset.theme = t.id;
    root.style.colorScheme = t.light ? 'light' : 'dark';
    for (const key in t.vars) root.style.setProperty('--' + key, t.vars[key]);
    return t;
  }

  window.Themes = {
    list: THEMES.map((t) => ({ id: t.id, name: t.name, light: t.light })),
    get,
    has,
    apply,
  };
})();