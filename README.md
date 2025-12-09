# LaserOstop Backend API

Express.js backend for LaserOstop booking system. Integrates with Smart Agenda API.

## Hostinger Deployment

### 1. Import from GitHub
- Go to Hostinger hPanel → Websites → Node.js
- Select "Import from GitHub"
- Connect this repository

### 2. Configure Environment Variables
In Hostinger Node.js settings, add these environment variables:

| Variable | Description |
|----------|-------------|
| `SMART_AGENDA_BASE_URL` | `https://www.smart-agenda.fr/api` |
| `SMART_AGENDA_LOGIN` | Your Smart Agenda login |
| `SMART_AGENDA_PWD` | Your Smart Agenda password |
| `SMART_AGENDA_API_ID` | Your API ID |
| `SMART_AGENDA_API_KEY` | Your API key |
| `SENDGRID_API_KEY` | SendGrid API key (optional) |
| `ADMIN_EMAIL` | Email for booking notifications |
| `FROM_EMAIL` | Sender email address |

### 3. Start Application
- Entry point: `server.js`
- Node version: 18+
- The app will start automatically

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health` | Health check |
| GET | `/api/centers` | Get all centers |
| GET | `/api/appointment-types?centerId=X` | Get appointment types |
| GET | `/api/availability?agendaId=X&typeId=Y&startDate=Z&endDate=W` | Get available slots |
| POST | `/api/booking` | Create a booking |

## Local Development

```bash
# Install dependencies
npm install

# Create .env file from example
cp .env.example .env
# Edit .env with your credentials

# Start server
npm start
```

Server runs on `http://localhost:3000`
