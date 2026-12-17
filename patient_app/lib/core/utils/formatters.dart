import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../theme/app_theme.dart';

bool isValidGpsCoordinate(double? lat, double? lng) {
  if (lat == null || lng == null) return false;
  if (!lat.isFinite || !lng.isFinite) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (lat == 0.0 && lng == 0.0) return false;
  return true;
}

String formatDateTime(DateTime? dt, {String fallback = 'Not available'}) {
  if (dt == null) return fallback;
  final local = dt.toLocal();
  return DateFormat('dd MMM yyyy, hh:mm a').format(local);
}

String formatTimeOnly(DateTime? dt, {String fallback = 'Not updated yet'}) {
  if (dt == null) return fallback;
  final local = dt.toLocal();
  return DateFormat('hh:mm:ss a').format(local);
}

String formatRelativeUpdate(DateTime? dt, {DateTime? now}) {
  if (dt == null) return 'No location received yet';
  final ref = now ?? DateTime.now();
  final diff = ref.difference(dt.toLocal());
  if (diff.inSeconds < 5) {
    return 'Just now (${formatTimeOnly(dt)})';
  }
  if (diff.inSeconds < 60) {
    return '${diff.inSeconds}s ago (${formatTimeOnly(dt)})';
  }
  if (diff.inMinutes < 60) {
    return '${diff.inMinutes}m ago (${formatTimeOnly(dt)})';
  }
  return formatDateTime(dt);
}

String _formatUnknownStatusFallback(String raw) {
  final cleaned = raw.trim();
  if (cleaned.isEmpty) return 'Status Update';
  return cleaned
      .split(RegExp(r'[_\s\-]+'))
      .where((p) => p.isNotEmpty)
      .map(
        (p) =>
            '${p[0].toUpperCase()}${p.length > 1 ? p.substring(1).toLowerCase() : ''}',
      )
      .join(' ');
}

String deliveryStatusLabel(String status) {
  switch (status) {
    case 'assigned':
      return 'Assigned';
    case 'approved':
      return 'Approved';
    case 'dispatched':
      return 'Dispatched';
    case 'in_transit':
      return 'In Transit';
    case 'arrived':
      return 'Arrived';
    case 'completed':
      return 'Completed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return _formatUnknownStatusFallback(status);
  }
}

Color deliveryStatusForeground(String status) {
  switch (status) {
    case 'dispatched':
    case 'in_transit':
      return AppColors.infoBlue;
    case 'arrived':
    case 'completed':
      return AppColors.liveGreen;
    case 'cancelled':
      return AppColors.medicalRed;
    case 'approved':
    case 'assigned':
    default:
      return AppColors.textSecondary;
  }
}

Color deliveryStatusBackground(String status) {
  switch (status) {
    case 'dispatched':
    case 'in_transit':
      return AppColors.infoBlueSoft;
    case 'arrived':
    case 'completed':
      return AppColors.liveGreenSoft;
    case 'cancelled':
      return AppColors.medicalRedSoft;
    case 'approved':
    case 'assigned':
    default:
      return AppColors.surfaceSubtle;
  }
}

Color deliveryStatusBorder(String status) {
  switch (status) {
    case 'dispatched':
    case 'in_transit':
      return AppColors.infoBlueBorder;
    case 'arrived':
    case 'completed':
      return AppColors.liveGreenBorder;
    case 'cancelled':
      return AppColors.medicalRedBorder;
    case 'approved':
    case 'assigned':
    default:
      return AppColors.border;
  }
}

bool isValidIndianPinCode(String? raw) {
  if (raw == null) return false;
  return RegExp(r'^[1-9]\d{5}$').hasMatch(raw.trim());
}

String medicineRequestStatusLabel(String status) {
  switch (status.trim().toLowerCase()) {
    case 'pending_review':
      return 'Pending Review';
    case 'under_review':
      return 'Under Review';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'cancelled':
      return 'Cancelled';
    case 'fulfilled':
      return 'Fulfilled';
    default:
      return _formatUnknownStatusFallback(status);
  }
}

Color medicineRequestStatusForeground(String status) {
  switch (status.trim().toLowerCase()) {
    case 'under_review':
      return AppColors.infoBlue;
    case 'approved':
    case 'fulfilled':
      return AppColors.liveGreen;
    case 'rejected':
    case 'cancelled':
      return AppColors.medicalRed;
    case 'pending_review':
    default:
      return AppColors.staleAmber;
  }
}

Color medicineRequestStatusBackground(String status) {
  switch (status.trim().toLowerCase()) {
    case 'under_review':
      return AppColors.infoBlueSoft;
    case 'approved':
    case 'fulfilled':
      return AppColors.liveGreenSoft;
    case 'rejected':
    case 'cancelled':
      return AppColors.medicalRedSoft;
    case 'pending_review':
    default:
      return AppColors.staleAmberSoft;
  }
}

Color medicineRequestStatusBorder(String status) {
  switch (status.trim().toLowerCase()) {
    case 'under_review':
      return AppColors.infoBlueBorder;
    case 'approved':
    case 'fulfilled':
      return AppColors.liveGreenBorder;
    case 'rejected':
    case 'cancelled':
      return AppColors.medicalRedBorder;
    case 'pending_review':
    default:
      return AppColors.staleAmberBorder;
  }
}

String medicineRequestStatusExplanation(String status) {
  switch (status.trim().toLowerCase()) {
    case 'pending_review':
      return 'Your request has been submitted and is waiting for medical team review.';
    case 'under_review':
      return 'A medical coordinator is reviewing your medicine request and availability.';
    case 'approved':
      return 'Your medicine request has been approved and is awaiting delivery scheduling.';
    case 'rejected':
      return 'This medicine request could not be approved. Please contact your care coordinator for assistance.';
    case 'cancelled':
      return 'This medicine request was cancelled and will not be dispatched.';
    case 'fulfilled':
      return 'This medicine request has been fulfilled.';
    default:
      return 'Medicine request status updated.';
  }
}

String trackDeliveryStatusLabel(String status) {
  switch (status.trim().toLowerCase()) {
    case 'assigned':
      return 'Drone Assigned';
    case 'approved':
      return 'Preparing Medicine';
    case 'dispatched':
      return 'Delivery Started';
    case 'in_transit':
      return 'In Transit';
    case 'arrived':
      return 'Arrived';
    case 'completed':
      return 'Delivered';
    case 'cancelled':
      return 'Cancelled';
    default:
      return _formatUnknownStatusFallback(status);
  }
}

String trackRequestStatusLabel(String status) {
  switch (status.trim().toLowerCase()) {
    case 'pending_review':
      return 'Request Submitted';
    case 'under_review':
      return 'Preparing Medicine';
    case 'approved':
      return 'Request Accepted';
    case 'fulfilled':
      return 'Delivered';
    case 'rejected':
      return 'Cancelled';
    case 'cancelled':
      return 'Cancelled';
    default:
      return _formatUnknownStatusFallback(status);
  }
}

String deliveryStatusExplanation(String status, {String? destinationName}) {
  final dest = (destinationName != null && destinationName.trim().isNotEmpty)
      ? destinationName.trim()
      : 'your destination';
  switch (status) {
    case 'assigned':
      return 'A medical delivery has been assigned for $dest and is being prepared.';
    case 'approved':
      return 'Your delivery has been cleared for dispatch to $dest.';
    case 'dispatched':
      return 'The medical drone has departed toward $dest.';
    case 'in_transit':
      return 'Your medical package is currently on its way to $dest.';
    case 'arrived':
      return 'The delivery has arrived at $dest.';
    case 'completed':
      return 'Your medical delivery to $dest is complete.';
    case 'cancelled':
      return 'This delivery was cancelled.';
    default:
      return 'Delivery status updated.';
  }
}
