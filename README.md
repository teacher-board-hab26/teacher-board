Run: npm install && TEACHER_KEY=yourSecret ROOM_HOURS=4 PORT=3000 node server.js
Open /, enter the key, create a room, send the link to one teacher. Rooms live in memory only, expire after ROOM_HOURS, nothing saved to disk.
Test: node test.js (needs Chrome). Put behind HTTPS before real use.
