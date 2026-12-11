Personal Finance Tracker (with signup / login)

SETUP
1. Copy your own style.css and reports.html into the public/ folder
   (they were not changed, they work with the new app.js as they are).
2. pip install -r requirements.txt
3. python server.py
4. Open http://127.0.0.1:5000  ->  Create an account  ->  start tracking.

FOLDER
  server.py        Flask backend + SQLite (creates finance.db automatically)
  public/          All pages: index.html (login), signup.html, dashboard, ...

HOW MANY PEOPLE USE THE PROJECT
  python server.py stats
