import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../models/medicine_request.dart';
import '../screens/auth/forgot_password_screen.dart';
import '../screens/auth/login_screen.dart';
import '../screens/auth/register_screen.dart';
import '../screens/details/delivery_details_screen.dart';
import '../screens/history/delivery_history_screen.dart';
import '../screens/home/home_screen.dart';
import '../screens/notifications/notifications_screen.dart';
import '../screens/profile/profile_help_screen.dart';
import '../screens/requests/my_requests_screen.dart';
import '../screens/requests/request_confirmation_screen.dart';
import '../screens/requests/request_details_screen.dart';
import '../screens/requests/request_medicine_screen.dart';
import '../screens/splash/splash_screen.dart';
import '../screens/tracking/live_tracking_screen.dart';
import '../state/auth_notifier.dart';
import '../state/notifications_notifier.dart';

class AppRoutes {
  const AppRoutes._();

  static const String splash = '/splash';
  static const String login = '/login';
  static const String register = '/register';
  static const String forgotPassword = '/forgot-password';
  static const String home = '/home';
  static const String tracking = '/tracking';
  static const String history = '/history';
  static const String notifications = '/notifications';
  static const String profile = '/profile';
  static const String requestMedicine = '/medicine-requests/new';
  static const String requestConfirmation = '/medicine-requests/confirmation';
  static const String myRequests = '/medicine-requests';

  static String deliveryDetails(String deliveryId) =>
      '/deliveries/${Uri.encodeComponent(deliveryId)}';
  static String requestDetails(String requestId) =>
      '/medicine-requests/${Uri.encodeComponent(requestId)}';
}

final routerProvider = Provider<GoRouter>((ref) {
  final refreshNotifier = ValueNotifier<int>(0);
  ref.listen<AuthState>(authProvider, (_, _) {
    refreshNotifier.value += 1;
  });
  ref.onDispose(refreshNotifier.dispose);

  return GoRouter(
    initialLocation: AppRoutes.splash,
    refreshListenable: refreshNotifier,
    redirect: (context, state) {
      final authState = ref.read(authProvider);
      final loc = state.matchedLocation;

      if (authState.status == AuthStatus.initial ||
          authState.status == AuthStatus.checking) {
        return loc == AppRoutes.splash ? null : AppRoutes.splash;
      }

      final isAuthRoute = loc == AppRoutes.login ||
          loc == AppRoutes.register ||
          loc == AppRoutes.forgotPassword;
      if (!authState.isSignedIn) {
        if (loc == AppRoutes.splash) return AppRoutes.login;
        return isAuthRoute ? null : AppRoutes.login;
      }

      if (loc == AppRoutes.splash || isAuthRoute) {
        return AppRoutes.home;
      }
      return null;
    },
    routes: <RouteBase>[
      GoRoute(
        path: AppRoutes.splash,
        builder: (context, state) => const SplashScreen(),
      ),
      GoRoute(
        path: AppRoutes.login,
        builder: (context, state) => const LoginScreen(),
      ),
      GoRoute(
        path: AppRoutes.register,
        builder: (context, state) => const RegisterScreen(),
      ),
      GoRoute(
        path: AppRoutes.forgotPassword,
        builder: (context, state) => const ForgotPasswordScreen(),
      ),
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) {
          return _PatientShellScaffold(navigationShell: navigationShell);
        },
        branches: <StatefulShellBranch>[
          StatefulShellBranch(
            routes: <RouteBase>[
              GoRoute(
                path: AppRoutes.home,
                builder: (context, state) => const HomeScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: <RouteBase>[
              GoRoute(
                path: AppRoutes.history,
                builder: (context, state) => const DeliveryHistoryScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: <RouteBase>[
              GoRoute(
                path: AppRoutes.notifications,
                builder: (context, state) => const NotificationsScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: <RouteBase>[
              GoRoute(
                path: AppRoutes.profile,
                builder: (context, state) => const ProfileHelpScreen(),
              ),
            ],
          ),
        ],
      ),
      GoRoute(
        path: AppRoutes.tracking,
        builder: (context, state) => const LiveTrackingScreen(),
      ),
      GoRoute(
        path: '/deliveries/:deliveryId',
        builder: (context, state) {
          final id = state.pathParameters['deliveryId'] ?? '';
          return DeliveryDetailsScreen(deliveryId: id);
        },
      ),
      GoRoute(
        path: AppRoutes.requestMedicine,
        builder: (context, state) => const RequestMedicineScreen(),
      ),
      GoRoute(
        path: AppRoutes.requestConfirmation,
        builder: (context, state) {
          final extra = state.extra;
          return RequestConfirmationScreen(
            request: extra is MedicineRequest ? extra : null,
          );
        },
      ),
      GoRoute(
        path: AppRoutes.myRequests,
        builder: (context, state) => const MyRequestsScreen(),
      ),
      GoRoute(
        path: '/medicine-requests/:requestId',
        builder: (context, state) {
          final id = state.pathParameters['requestId'] ?? '';
          final extra = state.extra;
          return RequestDetailsScreen(
            requestId: id,
            initialRequest: extra is MedicineRequest ? extra : null,
          );
        },
      ),
    ],
  );
});

class _PatientShellScaffold extends ConsumerWidget {
  const _PatientShellScaffold({required this.navigationShell});

  final StatefulNavigationShell navigationShell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unreadCount = ref.watch(unreadNotificationsCountProvider);
    final currentIndex = navigationShell.currentIndex;

    void selectBranch(int index) {
      navigationShell.goBranch(
        index,
        initialLocation: index == navigationShell.currentIndex,
      );
    }

    return Scaffold(
      body: navigationShell,
      bottomNavigationBar: Material(
        color: Colors.white,
        child: DecoratedBox(
          decoration: const BoxDecoration(
            color: Colors.white,
            border: Border(top: BorderSide(color: Color(0xFFE2E8F0))),
          ),
          child: SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: <Widget>[
                  Expanded(
                    child: _NavTabButton(
                      icon: Icons.home_outlined,
                      selectedIcon: Icons.home,
                      label: 'Home',
                      selected: currentIndex == 0,
                      onTap: () => selectBranch(0),
                    ),
                  ),
                  Expanded(
                    child: _NavTabButton(
                      icon: Icons.history_outlined,
                      selectedIcon: Icons.history,
                      label: 'History',
                      selected: currentIndex == 1,
                      onTap: () => selectBranch(1),
                    ),
                  ),
                  Expanded(
                    child: _CenterRequestButton(
                      onTap: () => context.push(AppRoutes.requestMedicine),
                    ),
                  ),
                  Expanded(
                    child: _NavTabButton(
                      icon: Icons.notifications_outlined,
                      selectedIcon: Icons.notifications,
                      label: 'Updates',
                      selected: currentIndex == 2,
                      badgeCount: unreadCount,
                      onTap: () => selectBranch(2),
                    ),
                  ),
                  Expanded(
                    child: _NavTabButton(
                      icon: Icons.person_outline,
                      selectedIcon: Icons.person,
                      label: 'Profile',
                      selected: currentIndex == 3,
                      onTap: () => selectBranch(3),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _NavTabButton extends StatelessWidget {
  const _NavTabButton({
    required this.icon,
    required this.selectedIcon,
    required this.label,
    required this.selected,
    required this.onTap,
    this.badgeCount = 0,
  });

  final IconData icon;
  final IconData selectedIcon;
  final String label;
  final bool selected;
  final VoidCallback onTap;
  final int badgeCount;

  @override
  Widget build(BuildContext context) {
    final activeColor = const Color(0xFFDC2626);
    final inactiveColor = const Color(0xFF475569);
    final fg = selected ? activeColor : inactiveColor;
    final iconWidget = Icon(
      selected ? selectedIcon : icon,
      size: 24,
      color: fg,
    );

    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 48),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 4, horizontal: 2),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: selected
                        ? const Color(0xFFFEF2F2)
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: badgeCount > 0
                      ? Badge(
                          isLabelVisible: true,
                          label: Text('$badgeCount'),
                          child: iconWidget,
                        )
                      : iconWidget,
                ),
                const SizedBox(height: 2),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: fg,
                      fontSize: 11.5,
                      fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _CenterRequestButton extends StatelessWidget {
  const _CenterRequestButton({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Request Medicine',
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Transform.translate(
            offset: const Offset(0, -10),
            child: Tooltip(
              message: 'Request Medicine',
              child: Material(
                key: const Key('center-request-medicine-button'),
                color: const Color(0xFFDC2626),
                elevation: 4,
                shadowColor: const Color(0x55DC2626),
                shape: const CircleBorder(),
                child: InkWell(
                  onTap: onTap,
                  customBorder: const CircleBorder(),
                  child: const SizedBox(
                    width: 48,
                    height: 48,
                    child: Icon(Icons.add, color: Colors.white, size: 28),
                  ),
                ),
              ),
            ),
          ),
          Transform.translate(
            offset: const Offset(0, -4),
            child: const FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(
                'Request',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: Color(0xFFDC2626),
                  fontSize: 11.5,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
