"""
AirIsDrop Django Backend User Sync View
Syncs Firebase Authenticated Users into Django MySQL (airisdrop DB)
"""

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.contrib.auth.models import User
import json

@csrf_exempt
def sync_user(request):
    if request.method == 'POST':
        try:
            data = json.loads(request.body)
            uid = data.get('uid')
            email = data.get('email', '')
            display_name = data.get('display_name') or data.get('displayName') or ''

            if not uid:
                return JsonResponse({'error': 'UID is required'}, status=400)

            user, created = User.objects.get_or_create(
                username=uid,
                defaults={'email': email, 'first_name': display_name}
            )
            if not created:
                user.email = email
                user.first_name = display_name
                user.save()

            return JsonResponse({'status': 'success', 'uid': uid, 'email': email})
        except Exception as e:
            return JsonResponse({'error': str(e)}, status=500)
    return JsonResponse({'error': 'Invalid request method'}, status=400)
