# MCP API Integration Guide

## Overview
AirIsDrop is now integrated with MCP (Model Context Protocol) API for enhanced AI-powered features.

## API Key Configuration

### Environment Variable
The MCP API key is stored in `.env`:
```bash
MCP_API_KEY=[REDACTED_MCP_KEY]
```

### Frontend Integration
The MCP API key is automatically injected into all HTTP requests via `api.js`:

```javascript
// All API requests automatically include the MCP API key
const response = await api.post('/api/endpoint', { data });

// Access the MCP API key if needed
const mcpKey = api.getMcpApiKey();
```

## Request Headers
Every API request now includes:
```
X-MCP-API-Key: [REDACTED_MCP_KEY]
Authorization: Bearer <firebase_jwt_token>  // if user is logged in
Content-Type: application/json
```

## Backend Integration
To verify MCP API key on the backend (Node.js/Express):

```javascript
// middleware/mcpAuth.js
function verifyMcpApiKey(req, res, next) {
  const mcpKey = req.headers['x-mcp-api-key'];
  
  if (!mcpKey || mcpKey !== process.env.MCP_API_KEY) {
    return res.status(403).json({ 
      error: 'Invalid or missing MCP API key' 
    });
  }
  
  next();
}

module.exports = verifyMcpApiKey;
```

```javascript
// Apply to routes
const verifyMcpApiKey = require('./middleware/mcpAuth');

app.use('/api/mcp/*', verifyMcpApiKey);
```

## Security Notes
1. **Never expose API key in client-side code**: Currently hardcoded for development. In production, this should come from environment variables or a secure config endpoint.
2. **HTTPS Only**: All MCP API requests should go over HTTPS
3. **Rate Limiting**: Implement rate limiting on backend for MCP endpoints
4. **Key Rotation**: Regularly rotate MCP API keys

## Production Recommendations
For production deployment:
1. Move MCP_API_KEY to server-side environment variables only
2. Create a secure `/api/config` endpoint that returns the key only to authenticated users
3. Implement key rotation strategy
4. Add MCP request logging and monitoring

## Testing
Test MCP API integration:
```javascript
// In browser console
console.log('MCP API Key:', api.getMcpApiKey());

// Make a test request
const result = await api.get('/api/health');
console.log('Headers sent:', result);
```

## Status
✅ MCP API key configured  
✅ Auto-injection in all API requests  
✅ Frontend integration complete  
⏳ Backend verification pending  
⏳ Production security hardening pending  

## Next Steps
1. Update backend to verify `X-MCP-API-Key` header
2. Implement MCP-specific endpoints (if needed)
3. Add MCP API error handling
4. Implement secure key management for production
