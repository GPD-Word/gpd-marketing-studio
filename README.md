# GPD Marketing Frontend

This folder is a standalone Netlify site repository. Set the site root to
`frontend/` when deploying from the monorepo, or push this folder's contents to
a frontend-only repository.

Netlify builds with `npm run build`; `netlify.toml` publishes `dist/` and routes
other paths to `index.html`. Set `VITE_API_URL` to the public backend origin in
the Netlify site environment, for example
`https://gpd-marketing-studio-backend.onrender.com`. The frontend uses that
origin for API requests, including `/health`, and the TikTok sign-in helper can
display the same direct API URL.
