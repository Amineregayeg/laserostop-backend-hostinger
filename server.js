/**
 * LaserOstop Backend API Server
 * Express server for Hostinger Node.js hosting
 * Integrates with Smart Agenda API for booking management
 */

const express = require('express');
const cors = require('cors');
const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));

// Initialize Express app
const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// Request logging middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// ========== CONFIGURATION ==========

// Smart Agenda API Configuration from environment variables
const SMART_AGENDA_BASE_URL = process.env.SMART_AGENDA_BASE_URL;
const CREDENTIALS = {
  login: process.env.SMART_AGENDA_LOGIN,
  pwd: process.env.SMART_AGENDA_PWD,
  api_id: process.env.SMART_AGENDA_API_ID,
  api_key: process.env.SMART_AGENDA_API_KEY
};

// SendGrid for email notifications
let sgMail;
try {
  sgMail = require('@sendgrid/mail');
  if (process.env.SENDGRID_API_KEY) {
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    console.log('SendGrid initialized');
  } else {
    console.warn('SENDGRID_API_KEY not found - admin emails will be skipped');
  }
} catch (error) {
  console.error('Failed to load SendGrid:', error.message);
  sgMail = null;
}

// Token cache (persists across requests)
let tokenCache = {
  token: null,
  userToken: null,
  expiry: null
};

// ========== TOKEN MANAGEMENT ==========

/**
 * Get valid token from cache or request new one
 */
async function getToken() {
  // Check if cached token is still valid (with 5 min buffer)
  if (tokenCache.token && tokenCache.expiry && Date.now() < tokenCache.expiry - 300000) {
    console.log('Using cached token');
    return tokenCache.token;
  }

  console.log('Requesting new token from Smart Agenda...');

  try {
    const response = await fetch(`${SMART_AGENDA_BASE_URL}/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(CREDENTIALS)
    });

    if (!response.ok) {
      throw new Error(`Token request failed: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();

    if (!data.token || !data.user_token) {
      throw new Error('Token response missing required fields');
    }

    // Cache the token (valid for 2 hours)
    tokenCache = {
      token: data.token,
      userToken: data.user_token,
      expiry: Date.now() + (2 * 60 * 60 * 1000) // 2 hours
    };

    console.log('New token obtained and cached');
    return tokenCache.token;
  } catch (error) {
    console.error('Token request error:', error.message);
    throw error;
  }
}

/**
 * Make authenticated request to Smart Agenda API
 */
async function smartAgendaRequest(endpoint, options = {}) {
  const token = await getToken();

  const url = `${SMART_AGENDA_BASE_URL}${endpoint}`;
  const headers = {
    'X-SMARTAPI-TOKEN': token,
    'Content-Type': 'application/json',
    ...options.headers
  };

  console.log(`Smart Agenda API: ${options.method || 'GET'} ${endpoint}`);

  const response = await fetch(url, {
    ...options,
    headers
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`Smart Agenda API error: ${response.status}`, errorText);
    throw new Error(`Smart Agenda API error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

// ========== API HANDLERS ==========

/**
 * GET /api/centers
 * Get all active centers from pdo_agenda
 */
async function getCenters() {
  const agendas = await smartAgendaRequest('/pdo_agenda');
  const groups = await smartAgendaRequest('/pdo_groupe');

  const groupMap = {};
  groups.forEach(g => groupMap[g.libelle] = g);

  const activeCenters = agendas
    .filter(agenda => agenda.affiche_agenda === 'O')
    .filter(agenda => agenda.id !== '53') // Exclude "RDV ANNULE"
    .map(agenda => {
      const matchingGroup = groupMap[agenda.nom] || {};
      return {
        id: agenda.id,
        name: agenda.nom,
        login: agenda.login,
        order: parseInt(agenda.ordre) || 0,
        image: matchingGroup.image || '',
        address: matchingGroup.perso1 ? matchingGroup.perso1.replace(/<[^>]*>/g, '') : '',
        mapLink: matchingGroup.perso2 ? matchingGroup.perso2.match(/href="([^"]*)"/)?.[1] : '',
        bookingLink: matchingGroup.link_rdv || ''
      };
    })
    .sort((a, b) => a.order - b.order);

  return activeCenters;
}

/**
 * GET /api/appointment-types
 * Fetch appointment types for a specific center
 */
async function getAppointmentTypes(centerId) {
  const types = await smartAgendaRequest('/pdo_type_rdv');

  let filteredTypes = types;
  if (centerId) {
    filteredTypes = filteredTypes.filter(type => type.id_groupe === centerId);
  }

  const formattedTypes = filteredTypes.map(type => ({
    id: type.id,
    name: type.nom,
    duration: parseInt(type.duree),
    price: parseFloat(type.prix_ttc),
    deposit: type.acompte ? parseFloat(type.acompte) : 0,
    centerId: type.id_groupe,
    description: type.description,
    instructions: type.perso1,
    stripeLink: type.perso2,
    bookingLink: type.link_rdv,
    afficherSite: type.afficher_site,
    reservable: type.reservable
  }));

  return formattedTypes;
}

/**
 * GET /api/availability
 * Get available time slots
 */
async function getAvailability(params) {
  const { agendaId, typeId, startDate, endDate } = params;

  if (!startDate || !endDate) {
    throw new Error('startDate and endDate are required');
  }
  if (!agendaId) {
    throw new Error('agendaId is required');
  }
  if (!typeId) {
    throw new Error('typeId is required');
  }

  const payload = {
    pdo_type_rdv_id: typeId,
    pdo_agenda_id: agendaId,
    date_a_partir_de: startDate,
    date_fin: endDate
  };

  const token = await getToken();
  const url = `${SMART_AGENDA_BASE_URL}/service/getAvailabilities`;
  const headers = {
    'X-SMARTAPI-TOKEN': token,
    'Content-Type': 'application/json'
  };

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });

  // 404 means no availability - return empty array
  if (response.status === 404) {
    console.log(`No availability for agenda ${agendaId}, type ${typeId}`);
    return [];
  }

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`Smart Agenda API error: ${response.status}`, errorText);
    throw new Error(`Smart Agenda API error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

/**
 * Send admin notification email
 */
async function sendAdminNotificationEmail(bookingDetails) {
  if (!sgMail || !process.env.SENDGRID_API_KEY) {
    console.log('SendGrid not configured - skipping admin email');
    return;
  }

  const { fullName, email, phone, centerName, appointmentType, startTime, appointmentId } = bookingDetails;

  const msg = {
    to: process.env.ADMIN_EMAIL || 'laserostop.espagne@gmail.com',
    from: process.env.FROM_EMAIL || 'aminregeq1@gmail.com',
    subject: `Nueva Reserva - ${centerName}`,
    text: `
Nueva reserva confirmada:

Centro: ${centerName}
Cliente: ${fullName}
Email: ${email}
Telefono: ${phone}
Tipo de sesion: ${appointmentType}
Fecha y hora: ${new Date(startTime).toLocaleString('es-ES', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })}
ID de cita: ${appointmentId}

---
Este email fue generado automaticamente por el sistema de reservas LaserOstop.
    `.trim(),
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9f9f9;">
        <div style="background-color: white; border-radius: 10px; padding: 30px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <h2 style="color: #10b981; margin-top: 0;">Nueva Reserva Confirmada</h2>
          <div style="background-color: #f0fdf4; border-left: 4px solid #10b981; padding: 15px; margin: 20px 0;">
            <p style="margin: 0; font-weight: bold; color: #059669;">Centro: ${centerName}</p>
          </div>
          <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 10px 0; font-weight: bold; color: #6b7280;">Cliente:</td>
              <td style="padding: 10px 0;">${fullName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 10px 0; font-weight: bold; color: #6b7280;">Email:</td>
              <td style="padding: 10px 0;"><a href="mailto:${email}" style="color: #10b981;">${email}</a></td>
            </tr>
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 10px 0; font-weight: bold; color: #6b7280;">Telefono:</td>
              <td style="padding: 10px 0;"><a href="tel:${phone}" style="color: #10b981;">${phone}</a></td>
            </tr>
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 10px 0; font-weight: bold; color: #6b7280;">Tipo de sesion:</td>
              <td style="padding: 10px 0;">${appointmentType}</td>
            </tr>
            <tr style="border-bottom: 1px solid #e5e7eb;">
              <td style="padding: 10px 0; font-weight: bold; color: #6b7280;">Fecha y hora:</td>
              <td style="padding: 10px 0;">${new Date(startTime).toLocaleString('es-ES', {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
              })}</td>
            </tr>
            <tr>
              <td style="padding: 10px 0; font-weight: bold; color: #6b7280;">ID de cita:</td>
              <td style="padding: 10px 0;">${appointmentId}</td>
            </tr>
          </table>
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">
          <p style="color: #9ca3af; font-size: 12px; text-align: center; margin: 0;">
            Este email fue generado automaticamente por el sistema de reservas LaserOstop
          </p>
        </div>
      </div>
    `
  };

  try {
    await sgMail.send(msg);
    console.log('Admin notification email sent to:', msg.to);
  } catch (error) {
    console.error('Failed to send admin email:', error.message);
  }
}

/**
 * POST /api/booking
 * Create a booking in Smart Agenda
 */
async function createBooking(bookingData) {
  const { fullName, email, phone, centerId, typeId, startTime, endTime, source } = bookingData;
  const agendaId = centerId;

  console.log('Received booking request:', { fullName, email, phone, agendaId, typeId, startTime, endTime, source: source || 'direct' });

  if (!fullName || !email || !phone || !agendaId || !typeId || !startTime || !endTime) {
    throw new Error('Missing required fields');
  }

  // Split full name
  const nameParts = fullName.trim().split(' ');
  const lastName = nameParts[nameParts.length - 1];
  const firstName = nameParts.slice(0, -1).join(' ') || lastName;

  // Check if client exists
  console.log('Checking for existing client with email:', email);
  const clients = await smartAgendaRequest('/pdo_client');
  let client = clients.find(c => c.mail === email);

  // Create client if doesn't exist
  if (!client) {
    console.log('Creating new client...');
    const clientData = {
      nom: lastName,
      prenom: firstName,
      mail: email,
      telephone: phone
    };

    client = await smartAgendaRequest('/pdo_client', {
      method: 'POST',
      body: JSON.stringify(clientData)
    });
    console.log('Client created:', client.id);
  } else {
    console.log('Existing client found:', client.id);
  }

  // Get resource
  const resources = await smartAgendaRequest('/pdo_ressource');
  const resourceId = resources.find(r => r.id === '-1')?.id || resources[0]?.id || '-1';

  // Create appointment
  console.log('Creating appointment...');
  const appointmentData = {
    client_id: client.id,
    presta_id: typeId,
    ressource_id: resourceId,
    start_date: startTime,
    end_date: endTime,
    equipe_id: agendaId,
    internet: 'O'
  };

  const appointment = await smartAgendaRequest('/pdo_events', {
    method: 'POST',
    body: JSON.stringify(appointmentData)
  });

  console.log('Appointment created:', appointment.id);

  // Send admin notification email
  try {
    const centers = await smartAgendaRequest('/pdo_groupe');
    const centerName = centers.find(c => c.id === centerId)?.nom || `Center ${centerId}`;

    const types = await smartAgendaRequest('/pdo_type_rdv');
    const appointmentType = types.find(t => t.id === typeId)?.nom || `Type ${typeId}`;

    await sendAdminNotificationEmail({
      fullName,
      email,
      phone,
      centerName,
      appointmentType,
      startTime,
      appointmentId: appointment.id
    });
  } catch (emailError) {
    console.error('Email notification failed:', emailError.message);
  }

  return {
    success: true,
    appointmentId: appointment.id,
    clientId: client.id,
    message: 'Booking created successfully'
  };
}

// ========== EXPRESS ROUTES ==========

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    tokenCached: !!tokenCache.token
  });
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    name: 'LaserOstop Backend API',
    version: '1.0.0',
    endpoints: [
      'GET /api/health',
      'GET /api/centers',
      'GET /api/appointment-types?centerId=X',
      'GET /api/availability?agendaId=X&typeId=Y&startDate=Z&endDate=W',
      'POST /api/booking'
    ]
  });
});

// Get centers
app.get('/api/centers', async (req, res) => {
  try {
    const data = await getCenters();
    res.json(data);
  } catch (error) {
    console.error('Error fetching centers:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Get appointment types
app.get('/api/appointment-types', async (req, res) => {
  try {
    const { centerId } = req.query;
    if (!centerId) {
      return res.status(400).json({ error: 'centerId is required' });
    }
    const data = await getAppointmentTypes(centerId);
    res.json(data);
  } catch (error) {
    console.error('Error fetching appointment types:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Get availability
app.get('/api/availability', async (req, res) => {
  try {
    const data = await getAvailability(req.query);
    res.json(data);
  } catch (error) {
    console.error('Error fetching availability:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Create booking
app.post('/api/booking', async (req, res) => {
  try {
    const result = await createBooking(req.body);
    res.json(result);
  } catch (error) {
    console.error('Error creating booking:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ========== START SERVER ==========

app.listen(PORT, () => {
  console.log(`LaserOstop Backend API running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);

  // Validate environment variables
  const requiredVars = ['SMART_AGENDA_BASE_URL', 'SMART_AGENDA_LOGIN', 'SMART_AGENDA_PWD', 'SMART_AGENDA_API_ID', 'SMART_AGENDA_API_KEY'];
  const missing = requiredVars.filter(v => !process.env[v]);
  if (missing.length > 0) {
    console.warn('Missing environment variables:', missing.join(', '));
  } else {
    console.log('All required environment variables are set');
  }
});
