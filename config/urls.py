"""
URL configuration for config project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.1/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.urls import path

from chat import cashouts, files, message_actions, preferences, replies, search, views

urlpatterns = [
    path('admin/', admin.site.urls),
    path("api/register/", views.register),
    path("api/login/", views.login),
    path("api/logout/", views.logout),
    path("api/verify/", views.verify_email),
    path("api/resend-verification/", views.resend_verification),
    path("api/conversations/", views.conversations),
    path("api/conversations/<int:pk>/", views.conversation_detail),
    path("api/conversations/<int:pk>/messages/", views.messages),
    path("api/messages/<int:pk>/", views.edit_message),
    path("api/messages/<int:pk>/reaction/", message_actions.reaction),
    path("api/messages/<int:pk>/pin/", message_actions.pin),
    path("api/messages/<int:pk>/saved/", message_actions.save),
    path("api/conversations/<int:pk>/pinned/", message_actions.pinned),
    path("api/conversations/<int:pk>/media/", search.media),
    path("api/preferences/", preferences.preferences),
    path("api/search/", search.search),
    path("api/saved/", message_actions.saved),
    path("api/files/<int:expires>/<str:signature>/<path:name>", files.chat_file),
    path("api/config/", views.site_config),
    path("api/cashouts/", cashouts.cashouts),
    path("api/rules/", views.platform_rules),
    path("api/quick-replies/", replies.quick_replies),
    path("api/push/", views.push_key),
    path("api/push/subscribe/", views.push_subscribe),
    path("api/push/unsubscribe/", views.push_unsubscribe),
    path("api/favorites/", views.favorites),
    path("api/users/<int:pk>/favorite/", views.favorite_customer),
    path("api/users/", views.users),
    path("api/users/<int:pk>/", views.user_detail),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
