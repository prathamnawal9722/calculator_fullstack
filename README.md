# calculator_fullstack

Full stack calculator with guest mode and email OTP sign up/log in.

## Features
- Guest mode for first time users
- Email OTP sign up and login (verification required before login)
- Logged-in users store their last 5 calculations
- Simple calculator UI with history panel

## Local setup
```bash
npm install
npm run start
```

Visit http://localhost:3000

## OTP notes
This demo returns the OTP in the response when `NODE_ENV` is not `production`.
The UI displays that dev OTP so you can verify without a mail service.
