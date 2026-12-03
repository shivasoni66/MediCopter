/**
 * MEDICOPTER Internationalization (English / Hindi), Theme, Density & Device Profile Store
 * Preferences are persisted locally in localStorage ('medicopter_profile_prefs_v1').
 */
(function (global) {
    'use strict';

    const PROFILE_PREFS_KEY = 'medicopter_profile_prefs_v1';

    const DEFAULT_PROFILE_PREFS = Object.freeze({
        displayName: 'Operator',
        roleTitle: 'Ground Control',
        initials: 'OP',
        theme: 'light', // 'light' | 'dark' | 'system'
        language: 'en', // 'en' | 'hi'
        density: 'comfortable' // 'comfortable' | 'compact'
    });

    const DICT = {
        en: {
            'nav.dashboard': 'Dashboard',
            'nav.gps': 'GPS Tracking',
            'nav.telemetry': 'Telemetry',
            'nav.missions': 'Mission Control',
            'nav.hardware': 'Hardware Status',
            'nav.history': 'Flight History',
            'nav.alerts': 'Alerts',
            'nav.settings': 'Settings',

            'header.emergencyRtl': 'Emergency RTL',
            'header.rtlShort': 'RTL',
            'auth.banner': 'Sign in on the Settings page to view live hardware telemetry and saved records.',
            'auth.openSettings': 'Open Settings',

            'status.offline': 'Offline',
            'status.connected': 'Connected',
            'status.liveHardware': 'Live Hardware',
            'status.waitingTelemetry': 'Waiting for Telemetry',
            'status.waitingData': 'Waiting for Data',
            'status.stale': 'Stale',
            'status.disconnected': 'Disconnected',
            'status.noFix': 'No Fix',
            'status.unverified': 'Unverified',
            'status.invalid': 'Invalid',
            'status.unavailable': 'Unavailable',
            'status.notReported': 'Not Reported',
            'status.cameraDisconnected': 'Not Connected',
            'status.authRequired': 'Sign In Required',
            'status.groundedDisarmed': 'Grounded / Disarmed',
            'status.armed': 'Armed',
            'status.disarmed': 'Disarmed',
            'status.waiting': 'Waiting',

            'page.dashboard.title': 'Dashboard Overview',
            'page.dashboard.subtitle': 'Live aircraft status, location, and subsystem readiness',
            'page.gps.title': 'GPS Tracking',
            'page.gps.subtitle': 'Live aircraft coordinates, signal quality, and geofence status',
            'page.telemetry.title': 'Telemetry',
            'page.telemetry.subtitle': 'Attitude, speed, power system measurements, and live trends',
            'page.missions.title': 'Mission Control',
            'page.missions.subtitle': 'Flight stage monitor, mission planning, and safety controls',
            'page.hardware.title': 'Hardware Status',
            'page.hardware.subtitle': 'Component health and sensor readiness from connected aircraft hardware',
            'page.history.title': 'Flight History',
            'page.history.subtitle': 'Completed flights recorded from confirmed aircraft takeoff and landing',
            'page.alerts.title': 'Alerts',
            'page.alerts.subtitle': 'Flight, power, and GNSS notifications requiring operator attention',
            'page.settings.title': 'Settings',
            'page.settings.subtitle': 'Backend connection, home geofence, battery pack configuration, and operator authentication',

            'kpi.flightStage': 'Flight Stage',
            'kpi.battery': 'Battery',
            'kpi.battUnavailable': 'Voltage not verified',
            'kpi.battVerified': 'Power verified',
            'kpi.battUnverifiedSub': 'Pack voltage unverified',
            'kpi.battInvalidSub': 'Invalid voltage reading',
            'kpi.altitude': 'Altitude (MSL)',
            'kpi.groundSpeed': 'Ground Speed',
            'kpi.gpsVelocity': 'GNSS Velocity',
            'kpi.gpsPosition': 'GPS Position',

            'dash.openGps': 'Open GPS Tracking',
            'dash.activeMission': 'Active Mission',
            'dash.manage': 'Manage',
            'dash.hardwareStatus': 'Hardware Status',
            'dash.viewAll': 'View all',
            'dash.recentAlerts': 'Recent Alerts',
            'dash.noActiveMission': 'No active mission',
            'dash.noActiveAlerts': 'No active alerts.',

            'map.satelliteTitle': 'Satellite Map',
            'map.standardTitle': 'Standard Map',
            'map.noTarget': 'No Target Selected',
            'map.clearTarget': 'Clear Target',
            'map.setTarget': 'Set Target',
            'map.clickTarget': 'Click Map to Set',
            'map.follow': 'Follow',
            'map.following': 'Following',
            'map.route': 'Route',
            'map.trail': 'Trail',
            'map.geofence': 'Geofence',
            'map.satellite': 'Satellite',
            'map.standard': 'Standard',
            'map.center': 'Center',
            'map.lat': 'Lat',
            'map.lng': 'Lng',
            'map.fix': 'Fix',
            'map.geofenceShort': 'Geofence',
            'map.heading': 'Heading',
            'map.updated': 'Updated',
            'map.waitingGps': 'Waiting for live GPS position.',
            'map.waitingHomeConfigured': 'Home geofence configured ({radius}). Waiting for live GPS position.',
            'map.showingLastKnown': 'Showing last known aircraft position ({status}).',
            'map.liveUpdating': 'Live GPS position updating ({fix}).',
            'map.stdFallbackOsm': 'Switched Standard map to OpenStreetMap fallback tiles.',

            'geofence.off': 'Not Set',
            'geofence.hidden': 'Hidden',
            'geofence.homeOnly': 'Home Set ({lat}, {lng})',
            'geofence.armedRadius': 'Active ({radius})',
            'geofence.insideBanner': 'Inside Geofence · {dist} from Home (Limit {limit})',
            'geofence.outsideBanner': 'Outside Geofence Advisory · {dist} from Home (Exceeds {limit})',
            'geofence.gpsNotSetBanner': 'Home geofence radius {limit} active at {home}. Waiting for aircraft GPS.',
            'geofence.validNeedBothCoords': 'Enter both Home Latitude and Home Longitude to set Home.',
            'geofence.validNeedHomeForFence': 'Valid Home Latitude and Longitude are required when Geofence Radius is set.',
            'geofence.validInvalidLat': 'Home Latitude must be a number between -90 and 90.',
            'geofence.validInvalidLng': 'Home Longitude must be a number between -180 and 180.',
            'geofence.validInvalidRadius': 'Geofence Radius must be between 10 m and 50,000 m.',
            'geofence.clearedMsg': 'Home geofence cleared.',

            'gps.latitude': 'Latitude',
            'gps.longitude': 'Longitude',
            'gps.altMsl': 'Altitude (MSL)',
            'gps.altAgl': 'Altitude (AGL)',
            'gps.fixSats': 'Fix & Satellites',
            'gps.quality': 'Signal Quality',
            'gps.geofenceNotSet': 'Home point and geofence not configured. Configure them in Settings.',
            'gps.qualGood': 'Good',
            'gps.qualModerate': 'Moderate',
            'gps.qualPoor': 'Poor',
            'gps.qualUnavailable': 'Unavailable',
            'gps.bannerWait': 'Waiting for live GNSS receiver status.',
            'gps.bannerStale': 'GNSS status is stale ({sats} sats). Last fix: {fix}.',
            'gps.bannerPoor': 'Poor GPS quality ({sats} sats, HDOP {hdop}). Wait for clearer sky before flight.',
            'gps.bannerModerate': 'Moderate GPS quality ({sats} sats, HDOP {hdop}).',
            'gps.bannerGood': 'Good GNSS lock ({fix}, {sats} sats, HDOP {hdop}).',
            'gps.bannerNoFix': 'No GNSS fix ({sats} sats visible). Searching for satellites.',

            'tel.flightData': 'Flight Data',
            'tel.verticalSpeed': 'Vertical Speed',
            'tel.flightMode': 'Flight Mode',
            'tel.roll': 'Roll Angle',
            'tel.pitch': 'Pitch Angle',
            'tel.yaw': 'Yaw Angle',
            'tel.powerSystem': 'Power System',
            'tel.charge': 'Charge',
            'tel.voltage': 'Voltage',
            'tel.current': 'Current',
            'tel.motors': 'Propulsion',
            'tel.altTrend': 'Altitude Trend',
            'tel.speedTrend': 'Speed Trend',
            'tel.voltTrend': 'Voltage Trend',
            'tel.altSummaryWait': 'Altitude readings update here when telemetry is active.',
            'tel.altSummaryLive': 'Mean Sea Level: {msl} · Above Ground Level: {agl}',

            'units.metric': 'Metric (m, m/s)',
            'units.imperial': 'Imperial (ft, mph)',

            'missions.newMission': 'New Mission',
            'missions.safetyNotice': 'Telemetry-only ground station mode: Mission planning saves routes on the map, while flight controls remain locked. Use the FlySky FS-i6S transmitter for manual control.',
            'missions.createTitle': 'Create Mission Plan',
            'missions.editTitle': 'Edit Mission Plan',
            'missions.formTitle': 'Mission Title',
            'missions.formDest': 'Destination',
            'missions.formPayload': 'Payload Name',
            'missions.formLat': 'Destination Latitude',
            'missions.formLng': 'Destination Longitude',
            'missions.formPriority': 'Priority',
            'missions.savePlan': 'Save Mission Plan',
            'missions.updatePlan': 'Update Mission Plan',
            'missions.flightStage': 'Flight Stage',
            'missions.startDisabled': 'Start (Disabled)',
            'missions.holdDisabled': 'Hold (Disabled)',
            'missions.abortDisabled': 'Abort (Disabled)',
            'missions.rtlDisabled': 'RTL (Disabled)',
            'missions.selectedPlan': 'Selected Mission',
            'missions.showRoute': 'Show Route on Map',
            'missions.savedPlans': 'Saved Mission Plans',
            'missions.eventLog': 'Activity Log',
            'missions.noPlans': 'No saved missions yet. Click "+ New Mission" or click the map with Set Target.',
            'missions.noLogs': 'No activity recorded yet.',
            'missions.edit': 'Edit',
            'missions.delete': 'Delete',
            'missions.loadRoute': 'Show Route',
            'missions.stagePrelaunch': 'Pre-launch',
            'missions.stageTakeoff': 'Takeoff',
            'missions.stageEnroute': 'En Route',
            'missions.stageArrived': 'Arrived',
            'missions.stageDelivery': 'Delivery / Hover',
            'missions.stageReturning': 'Returning (RTL)',
            'missions.stageLanded': 'Landed / Disarmed',

            'history.exportCsv': 'Export CSV',
            'history.searchPlaceholder': 'Search flight ID, mission, or destination...',
            'history.allOutcomes': 'All Outcomes',
            'history.colId': 'Flight ID',
            'history.colTime': 'Flight Window',
            'history.colDuration': 'Duration',
            'history.colMaxAlt': 'Max Altitude',
            'history.colMaxSpeed': 'Max Speed',
            'history.colOutcome': 'Outcome',
            'history.colAction': 'Details',
            'history.empty': 'No flight records yet.',
            'history.details': 'Details',
            'history.noWaypoints': 'No route waypoints associated.',

            'alerts.all': 'All',
            'alerts.critical': 'Critical',
            'alerts.warning': 'Warning',
            'alerts.info': 'Info',
            'alerts.resolved': 'Resolved',
            'alerts.unreadBadge': '{count} Unread',
            'alerts.activeSection': 'Active Alerts',
            'alerts.resolvedSection': 'Resolved Alerts',
            'alerts.noneSelected': 'No Alert Selected',
            'alerts.selectHint': 'Click an alert card to inspect details.',
            'alerts.relatedHardware': 'Hardware:',
            'alerts.relatedMission': 'Mission:',
            'alerts.markRead': 'Mark Read',
            'alerts.resolve': 'Resolve Alert',
            'alerts.noneActive': 'No active alerts in this category.',
            'alerts.noneResolved': 'No resolved alerts yet.',
            'alerts.statusResolved': 'Resolved',

            'settings.backendAircraft': 'Aircraft & Server Connection',
            'settings.droneName': 'Aircraft Name',
            'settings.droneId': 'Device ID',
            'settings.apiUrl': 'Backend REST API URL',
            'settings.socketUrl': 'Backend Socket.IO URL',
            'settings.homeGeofence': 'Home Point & Geofence',
            'settings.homeName': 'Home Location Name',
            'settings.geofenceRadius': 'Geofence Radius (m)',
            'settings.geofenceHelp': 'Range 10–50,000 m. Requires both Home coordinates.',
            'settings.homeLat': 'Home Latitude',
            'settings.homeLng': 'Home Longitude',
            'settings.useDroneGps': 'Use Current Drone GPS',
            'settings.clearGeofence': 'Clear Geofence',
            'settings.displaySafety': 'Display, Battery Pack & Notifications',
            'settings.unitsLabel': 'Measurement Units',
            'settings.defaultMapLayer': 'Default Map Layer',
            'settings.refreshMs': 'UI Refresh Interval (ms)',
            'settings.battCells': 'Battery Pack Cell Count',
            'settings.battCellsHelp': 'Set only if pack size is verified on the aircraft.',
            'settings.followDefault': 'Follow aircraft by default',
            'settings.lowBattAlert': 'Alert on low battery (<20%)',
            'settings.staleAlert': 'Alert on stale telemetry',
            'settings.testConn': 'Test Connection',
            'settings.resetDefaults': 'Reset Defaults',
            'settings.saveSettings': 'Save Settings',
            'settings.operatorAuth': 'Operator Authentication',
            'settings.authHelp': 'Enter your operator access token to unlock live telemetry streams and database actions.',
            'settings.signIn': 'Sign In',
            'settings.signOut': 'Sign Out',
            'settings.signedInBadge': 'Session Active',
            'settings.signedOutBadge': 'Not Signed In',
            'settings.diagnostics': 'System Connection Diagnostics',
            'settings.diagnosticsDesc': 'Backend transport, Socket.IO, ESP32 WebSocket, packet rate, and database health.',
            'settings.savedMsg': 'Settings saved.',
            'settings.resetMsg': 'Default configuration restored.',

            'diag.backendHost': 'Backend Host',
            'diag.socketStatus': 'Browser Socket.IO',
            'diag.deviceWs': 'Device WebSocket',
            'diag.lastPacket': 'Last Telemetry Packet',
            'diag.packetRate': 'Incoming Rate',
            'diag.dbStatus': 'MongoDB Atlas',

            'rtlModal.title': 'Telemetry-Only Mode Active',
            'rtlModal.body': 'Browser flight commands are disabled for safety. Use the FlySky FS-i6S transmitter to trigger Return to Launch.',
            'rtlModal.goMissions': 'Open Mission Control',

            'profile.openTooltip': 'Operator Profile & Preferences',
            'profile.title': 'Operator Profile & Preferences',
            'profile.deviceNote': 'Preferences are saved locally on this device.',
            'profile.nameLabel': 'Display Name',
            'profile.initialsLabel': 'Avatar Initials',
            'profile.roleLabel': 'Role Title',
            'profile.themeLabel': 'Theme',
            'profile.themeLight': 'Light',
            'profile.themeDark': 'Dark',
            'profile.themeSystem': 'System',
            'profile.languageLabel': 'Language',
            'profile.densityLabel': 'Interface Density',
            'profile.densityComfortable': 'Comfortable',
            'profile.densityCompact': 'Compact',
            'profile.save': 'Save Profile',
            'profile.saved': 'Profile saved on this device.',

            'hw.updatedAt': 'Updated {time}',
            'hw.bridgeOff': 'Aircraft telemetry bridge is offline.',
            'hw.bridgeOn': 'Bridge online and forwarding telemetry.',
            'hw.bridgeWeakWifi': 'Weak aircraft Wi-Fi signal ({rssi} dBm).',
            'hw.fcActive': 'Flight controller active in {mode} mode ({arm}).',
            'hw.fcWaiting': 'Waiting for flight controller heartbeat.',
            'hw.fcTimeout': 'Flight controller heartbeat timed out.',
            'hw.gpsGood': '{fix} · {sats} sats · HDOP {hdop}',
            'hw.gpsWait': 'Waiting for GNSS coordinates.',
            'hw.gpsWarnWeak': 'GNSS lock lost or weak signal.',
            'hw.battOk': '{volt} · {pct} · {curr}',
            'hw.battNoData': 'Battery readings not yet received.',
            'hw.rcConnected': 'Radio control link active ({rssi} dBm).',
            'hw.rcUnavailable': 'Radio link signal strength not reported.',
            'hw.escActive': 'Propulsion telemetry active ({rpm} RPM avg).',
            'hw.escUnavailable': 'ESC RPM feedback not connected.',
            'hw.camDisconnected': 'Camera module is not connected to this link.',
            'hw.servoNotReported': 'Payload release switch feedback not reported.',
            'hw.servoPwmOnly': 'Servo pulse active; physical release sensor not installed.',
            'hw.servoConfirmed': 'Payload release status: {status}.',
            'hw.warnLinkDown': 'Ground station link disconnected',
            'hw.warnBridgeOffline': 'Aircraft telemetry link offline',
            'hw.warnFcTimeout': 'Flight controller heartbeat timed out',
            'hw.warnGpsNoFix': 'Waiting for 2D/3D GNSS fix',
            'hw.warnGpsTimeout': 'GNSS signal updates timed out',
            'hw.warnLowBatt': 'Low battery warning (<20%)',
            'hw.warnWeakRc': 'Weak radio signal',

            'common.status': 'Status',
            'common.destination': 'Destination',
            'common.payload': 'Payload',
            'common.mode': 'Mode',
            'common.coordinates': 'Coordinates',
            'common.distance': 'Distance',
            'common.cancel': 'Cancel',
            'common.close': 'Close'
        },
        hi: {
            'nav.dashboard': 'डैशबोर्ड',
            'nav.gps': 'GPS ट्रैकिंग',
            'nav.telemetry': 'टेलीमेट्री',
            'nav.missions': 'मिशन नियंत्रण',
            'nav.hardware': 'हार्डवेयर स्थिति',
            'nav.history': 'उड़ान इतिहास',
            'nav.alerts': 'अलर्ट',
            'nav.settings': 'सेटिंग्स',

            'header.emergencyRtl': 'आपातकालीन RTL',
            'header.rtlShort': 'RTL',
            'auth.banner': 'लाइव टेलीमेट्री और रिकॉर्ड देखने के लिए सेटिंग्स पेज पर साइन इन करें।',
            'auth.openSettings': 'सेटिंग्स खोलें',

            'status.offline': 'ऑफ़लाइन',
            'status.connected': 'कनेक्टेड',
            'status.liveHardware': 'लाइव हार्डवेयर',
            'status.waitingTelemetry': 'टेलीमेट्री की प्रतीक्षा',
            'status.waitingData': 'डेटा की प्रतीक्षा',
            'status.stale': 'रुका हुआ',
            'status.disconnected': 'डिसकनेक्टेड',
            'status.noFix': 'कोई सिग्नल नहीं',
            'status.unverified': 'असत्यापित',
            'status.invalid': 'अमान्य',
            'status.unavailable': 'अनुपलब्ध',
            'status.notReported': 'रिपोर्ट नहीं',
            'status.cameraDisconnected': 'कनेक्ट नहीं है',
            'status.authRequired': 'साइन इन आवश्यक',
            'status.groundedDisarmed': 'ज़मीन पर / डिसआर्म्ड',
            'status.armed': 'आर्म्ड',
            'status.disarmed': 'डिसआर्म्ड',
            'status.waiting': 'प्रतीक्षारत',

            'page.dashboard.title': 'डैशबोर्ड सारांश',
            'page.dashboard.subtitle': 'विमान की लाइव स्थिति, लोकेशन और सिस्टम तैयार स्थिति',
            'page.gps.title': 'GPS ट्रैकिंग',
            'page.gps.subtitle': 'लाइव विमान निर्देशांक, सिग्नल गुणवत्ता और जियोफेंस स्थिति',
            'page.telemetry.title': 'टेलीमेट्री',
            'page.telemetry.subtitle': 'झुकाव, गति, बैटरी पावर और लाइव ग्राफ',
            'page.missions.title': 'मिशन नियंत्रण',
            'page.missions.subtitle': 'उड़ान चरण, मिशन योजना और सुरक्षा नियंत्रण',
            'page.hardware.title': 'हार्डवेयर स्थिति',
            'page.hardware.subtitle': 'विमान के सभी उपकरणों और सेंसर की वास्तविक स्थिति',
            'page.history.title': 'उड़ान इतिहास',
            'page.history.subtitle': 'पुष्ट उड़ानों और लैंडिंग का रिकॉर्ड',
            'page.alerts.title': 'अलर्ट',
            'page.alerts.subtitle': 'उड़ान, बैटरी और GPS से जुड़ी महत्वपूर्ण सूचनाएं',
            'page.settings.title': 'सेटिंग्स',
            'page.settings.subtitle': 'सर्वर कनेक्शन, होम जियोफेंस, बैटरी सेटिंग्स और ऑपरेटर लॉगिन',

            'kpi.flightStage': 'उड़ान चरण',
            'kpi.battery': 'बैटरी',
            'kpi.battUnavailable': 'वोल्टेज सत्यापित नहीं',
            'kpi.battVerified': 'पावर सत्यापित',
            'kpi.battUnverifiedSub': 'बैटरी पैक सत्यापित नहीं',
            'kpi.battInvalidSub': 'अमान्य वोल्टेज रीडिंग',
            'kpi.altitude': 'ऊंचाई (MSL)',
            'kpi.groundSpeed': 'ज़मीनी गति',
            'kpi.gpsVelocity': 'GNSS गति',
            'kpi.gpsPosition': 'GPS स्थिति',

            'dash.openGps': 'GPS ट्रैकिंग खोलें',
            'dash.activeMission': 'सक्रिय मिशन',
            'dash.manage': 'प्रबंधन',
            'dash.hardwareStatus': 'हार्डवेयर स्थिति',
            'dash.viewAll': 'सभी देखें',
            'dash.recentAlerts': 'हाल के अलर्ट',
            'dash.noActiveMission': 'कोई सक्रिय मिशन नहीं',
            'dash.noActiveAlerts': 'कोई सक्रिय अलर्ट नहीं है।',

            'map.satelliteTitle': 'सैटेलाइट मानचित्र',
            'map.standardTitle': 'सामान्य मानचित्र',
            'map.noTarget': 'कोई लक्ष्य चयनित नहीं',
            'map.clearTarget': 'लक्ष्य हटाएं',
            'map.setTarget': 'लक्ष्य चुनें',
            'map.clickTarget': 'नक्शे पर क्लिक करें',
            'map.follow': 'फ़ॉलो करें',
            'map.following': 'फ़ॉलो चालू',
            'map.route': 'मार्ग',
            'map.trail': 'ट्रैक',
            'map.geofence': 'जियोफेंस',
            'map.satellite': 'सैटेलाइट',
            'map.standard': 'सामान्य',
            'map.center': 'केंद्रित करें',
            'map.lat': 'अक्षांश',
            'map.lng': 'देशांतर',
            'map.fix': 'सिग्नल',
            'map.geofenceShort': 'जियोफेंस',
            'map.heading': 'दिशा',
            'map.updated': 'अपडेट',
            'map.waitingGps': 'लाइव GPS स्थिति की प्रतीक्षा है।',
            'map.waitingHomeConfigured': 'होम जियोफेंस ({radius}) सेट है। लाइव GPS की प्रतीक्षा है।',
            'map.showingLastKnown': 'अंतिम ज्ञात विमान स्थिति दिख रही है ({status})।',
            'map.liveUpdating': 'लाइव GPS स्थिति अपडेट हो रही है ({fix})।',
            'map.stdFallbackOsm': 'सामान्य मानचित्र OpenStreetMap पर स्विच हो गया है।',

            'geofence.off': 'सेट नहीं',
            'geofence.hidden': 'छुपा हुआ',
            'geofence.homeOnly': 'होम सेट ({lat}, {lng})',
            'geofence.armedRadius': 'सक्रिय ({radius})',
            'geofence.insideBanner': 'जियोफेंस के भीतर · होम से {dist} (सीमा {limit})',
            'geofence.outsideBanner': 'जियोफेंस से बाहर चेतावनी · होम से {dist} ({limit} से अधिक)',
            'geofence.gpsNotSetBanner': 'होम {home} पर {limit} जियोफेंस सक्रिय है। GPS की प्रतीक्षा है।',
            'geofence.validNeedBothCoords': 'होम सेट करने के लिए अक्षांश और देशांतर दोनों भरें।',
            'geofence.validNeedHomeForFence': 'जियोफेंस त्रिज्या के लिए मान्य होम निर्देशांक आवश्यक हैं।',
            'geofence.validInvalidLat': 'होम अक्षांश -90 से 90 के बीच होना चाहिए।',
            'geofence.validInvalidLng': 'होम देशांतर -180 से 180 के बीच होना चाहिए।',
            'geofence.validInvalidRadius': 'जियोफेंस त्रिज्या 10 से 50,000 मीटर के बीच होनी चाहिए।',
            'geofence.clearedMsg': 'होम जियोफेंस साफ़ कर दिया गया।',

            'gps.latitude': 'अक्षांश',
            'gps.longitude': 'देशांतर',
            'gps.altMsl': 'ऊंचाई (MSL)',
            'gps.altAgl': 'ऊंचाई (AGL)',
            'gps.fixSats': 'फ़िक्स और उपग्रह',
            'gps.quality': 'सिग्नल गुणवत्ता',
            'gps.geofenceNotSet': 'होम बिंदु और जियोफेंस सेट नहीं हैं। इन्हें सेटिंग्स में कॉन्फ़िगर करें।',
            'gps.qualGood': 'अच्छा',
            'gps.qualModerate': 'मध्यम',
            'gps.qualPoor': 'कमज़ोर',
            'gps.qualUnavailable': 'अनुपलब्ध',
            'gps.bannerWait': 'लाइव GPS सिग्नल की प्रतीक्षा है।',
            'gps.bannerStale': 'GPS डेटा पुराना है ({sats} उपग्रह)। अंतिम फ़िक्स: {fix}।',
            'gps.bannerPoor': 'कमज़ोर GPS सिग्नल ({sats} उपग्रह, HDOP {hdop})। उड़ान से पहले स्पष्ट सिग्नल की प्रतीक्षा करें।',
            'gps.bannerModerate': 'मध्यम GPS सिग्नल ({sats} उपग्रह, HDOP {hdop})।',
            'gps.bannerGood': 'मजबूत GPS सिग्नल ({fix}, {sats} उपग्रह, HDOP {hdop})।',
            'gps.bannerNoFix': 'कोई GPS फ़िक्स नहीं ({sats} उपग्रह)। उपग्रह खोजे जा रहे हैं।',

            'tel.flightData': 'उड़ान डेटा',
            'tel.verticalSpeed': 'ऊर्ध्वाधर गति',
            'tel.flightMode': 'फ्लाइट मोड',
            'tel.roll': 'रोल कोण',
            'tel.pitch': 'पिच कोण',
            'tel.yaw': 'यॉ कोण',
            'tel.powerSystem': 'पावर सिस्टम',
            'tel.charge': 'चार्ज',
            'tel.voltage': 'वोल्टेज',
            'tel.current': 'करंट',
            'tel.motors': 'मोटर और प्रोपल्शन',
            'tel.altTrend': 'ऊंचाई ग्राफ',
            'tel.speedTrend': 'गति ग्राफ',
            'tel.voltTrend': 'वोल्टेज ग्राफ',
            'tel.altSummaryWait': 'टेलीमेट्री सक्रिय होने पर ऊंचाई डेटा यहाँ दिखेगा।',
            'tel.altSummaryLive': 'समुद्र तल से ऊंचाई: {msl} · ज़मीन से ऊंचाई: {agl}',

            'units.metric': 'मीट्रिक (m, m/s)',
            'units.imperial': 'इंपीरियल (ft, mph)',

            'missions.newMission': 'नया मिशन',
            'missions.safetyNotice': 'केवल-निगरानी मोड सक्रिय: आप नक्शे पर मार्ग सहेज सकते हैं, परंतु फ्लाइट कमांड लॉक हैं। मैनुअल नियंत्रण के लिए FlySky FS-i6S ट्रांसमीटर का उपयोग करें।',
            'missions.createTitle': 'नया मिशन बनाएं',
            'missions.editTitle': 'मिशन संपादित करें',
            'missions.formTitle': 'मिशन का नाम',
            'missions.formDest': 'गंतव्य स्थान',
            'missions.formPayload': 'पेलोड विवरण',
            'missions.formLat': 'गंतव्य अक्षांश',
            'missions.formLng': 'गंतव्य देशांतर',
            'missions.formPriority': 'प्राथमिकता',
            'missions.savePlan': 'मिशन सहेजें',
            'missions.updatePlan': 'मिशन अपडेट करें',
            'missions.flightStage': 'उड़ान चरण',
            'missions.startDisabled': 'शुरू (बंद)',
            'missions.holdDisabled': 'होल्ड (बंद)',
            'missions.abortDisabled': 'रोकें (बंद)',
            'missions.rtlDisabled': 'RTL (बंद)',
            'missions.selectedPlan': 'चयनित मिशन',
            'missions.showRoute': 'नक्शे पर मार्ग दिखाएं',
            'missions.savedPlans': 'सहेजे गए मिशन',
            'missions.eventLog': 'गतिविधि लॉग',
            'missions.noPlans': 'कोई सहेजा गया मिशन नहीं है। नया मिशन जोड़ें या नक्शे पर लक्ष्य चुनें।',
            'missions.noLogs': 'अभी तक कोई गतिविधि दर्ज नहीं हुई।',
            'missions.edit': 'संपादित करें',
            'missions.delete': 'हटाएं',
            'missions.loadRoute': 'मार्ग दिखाएं',
            'missions.stagePrelaunch': 'प्री-लॉन्च',
            'missions.stageTakeoff': 'टेकऑफ़',
            'missions.stageEnroute': 'मार्ग में',
            'missions.stageArrived': 'गंतव्य पर पहुंचा',
            'missions.stageDelivery': 'डिलीवरी / होवर',
            'missions.stageReturning': 'वापसी (RTL)',
            'missions.stageLanded': 'लैंडिंग / डिसआर्म्ड',

            'history.exportCsv': 'CSV निर्यात करें',
            'history.searchPlaceholder': 'उड़ान ID, मिशन या गंतव्य खोजें...',
            'history.allOutcomes': 'सभी परिणाम',
            'history.colId': 'उड़ान ID',
            'history.colTime': 'उड़ान समय',
            'history.colDuration': 'अवधि',
            'history.colMaxAlt': 'अधिकतम ऊंचाई',
            'history.colMaxSpeed': 'अधिकतम गति',
            'history.colOutcome': 'परिणाम',
            'history.colAction': 'विवरण',
            'history.empty': 'कोई उड़ान रिकॉर्ड नहीं मिला।',
            'history.details': 'विवरण',
            'history.noWaypoints': 'कोई मार्ग वेपॉइंट जुड़े नहीं हैं।',

            'alerts.all': 'सभी',
            'alerts.critical': 'गंभीर',
            'alerts.warning': 'चेतावनी',
            'alerts.info': 'सूचना',
            'alerts.resolved': 'सुलझाए गए',
            'alerts.unreadBadge': '{count} अपठित',
            'alerts.activeSection': 'सक्रिय अलर्ट',
            'alerts.resolvedSection': 'सुलझाए गए अलर्ट',
            'alerts.noneSelected': 'कोई अलर्ट चयनित नहीं',
            'alerts.selectHint': 'विवरण देखने के लिए किसी अलर्ट पर क्लिक करें।',
            'alerts.relatedHardware': 'उपकरण:',
            'alerts.relatedMission': 'मिशन:',
            'alerts.markRead': 'पठित चिह्नित करें',
            'alerts.resolve': 'अलर्ट सुलझाएं',
            'alerts.noneActive': 'इस श्रेणी में कोई सक्रिय अलर्ट नहीं है।',
            'alerts.noneResolved': 'कोई सुलझाया गया अलर्ट नहीं है।',
            'alerts.statusResolved': 'सुलझाया गया',

            'settings.backendAircraft': 'विमान और सर्वर कनेक्शन',
            'settings.droneName': 'विमान का नाम',
            'settings.droneId': 'डिवाइस ID',
            'settings.apiUrl': 'बैकएंड REST API URL',
            'settings.socketUrl': 'बैकएंड Socket.IO URL',
            'settings.homeGeofence': 'होम पॉइंट और जियोफेंस',
            'settings.homeName': 'होम स्थान का नाम',
            'settings.geofenceRadius': 'जियोफेंस त्रिज्या (m)',
            'settings.geofenceHelp': 'सीमा 10–50,000 m। होम अक्षांश व देशांतर आवश्यक हैं।',
            'settings.homeLat': 'होम अक्षांश',
            'settings.homeLng': 'होम देशांतर',
            'settings.useDroneGps': 'वर्तमान ड्रोन GPS उपयोग करें',
            'settings.clearGeofence': 'जियोफेंस हटाएं',
            'settings.displaySafety': 'प्रदर्शन, बैटरी पैक और अलर्ट',
            'settings.unitsLabel': 'मापन इकाइयाँ',
            'settings.defaultMapLayer': 'डिफ़ॉल्ट मानचित्र लेयर',
            'settings.refreshMs': 'अपडेट अंतराल (ms)',
            'settings.battCells': 'बैटरी सेल संख्या',
            'settings.battCellsHelp': 'केवल तभी सेट करें जब विमान बैटरी पैक ज्ञात हो।',
            'settings.followDefault': 'डिफ़ॉल्ट रूप से विमान को फ़ॉलो करें',
            'settings.lowBattAlert': 'कम बैटरी (<20%) पर अलर्ट',
            'settings.staleAlert': 'रुकी टेलीमेट्री पर अलर्ट',
            'settings.testConn': 'कनेक्शन जांचें',
            'settings.resetDefaults': 'डिफ़ॉल्ट रीसेट करें',
            'settings.saveSettings': 'सेटिंग्स सहेजें',
            'settings.operatorAuth': 'ऑपरेटर प्रमाणीकरण',
            'settings.authHelp': 'लाइव टेलीमेट्री और डेटाबेस सेवाओं के लिए ऑपरेटर टोकन दर्ज करें।',
            'settings.signIn': 'साइन इन',
            'settings.signOut': 'साइन आउट',
            'settings.signedInBadge': 'सत्र सक्रिय',
            'settings.signedOutBadge': 'साइन इन नहीं',
            'settings.diagnostics': 'सिस्टम कनेक्शन निदान',
            'settings.diagnosticsDesc': 'बैकएंड ट्रांसपोर्ट, Socket.IO, ESP32 WebSocket, पैकेट दर और डेटाबेस स्थिति।',
            'settings.savedMsg': 'सेटिंग्स सहेजी गईं।',
            'settings.resetMsg': 'डिफ़ॉल्ट सेटिंग्स पुनर्स्थापित की गईं।',

            'diag.backendHost': 'बैकएंड होस्ट',
            'diag.socketStatus': 'ब्राउज़र Socket.IO',
            'diag.deviceWs': 'डिवाइस WebSocket',
            'diag.lastPacket': 'अंतिम टेलीमेट्री पैकेट',
            'diag.packetRate': 'पैकेट प्राप्त दर',
            'diag.dbStatus': 'MongoDB Atlas',

            'rtlModal.title': 'केवल-निगरानी मोड सक्रिय',
            'rtlModal.body': 'सुरक्षा के लिए ब्राउज़र से उड़ान कमांड बंद हैं। रिटर्न टू लॉन्च (RTL) के लिए FlySky FS-i6S ट्रांसमीटर का उपयोग करें।',
            'rtlModal.goMissions': 'मिशन नियंत्रण खोलें',

            'profile.openTooltip': 'ऑपरेटर प्रोफ़ाइल और प्राथमिकताएं',
            'profile.title': 'ऑपरेटर प्रोफ़ाइल और प्राथमिकताएं',
            'profile.deviceNote': 'ये प्राथमिकताएं केवल इसी डिवाइस पर स्थानीय रूप से सहेजी जाती हैं।',
            'profile.nameLabel': 'प्रदर्शित नाम',
            'profile.initialsLabel': 'अवतार अक्षर',
            'profile.roleLabel': 'भूमिका शीर्षक',
            'profile.themeLabel': 'थीम',
            'profile.themeLight': 'लाइट',
            'profile.themeDark': 'डार्क',
            'profile.themeSystem': 'सिस्टम',
            'profile.languageLabel': 'भाषा',
            'profile.densityLabel': 'लेआउट घनत्व',
            'profile.densityComfortable': 'आरामदायक',
            'profile.densityCompact': 'सघन',
            'profile.save': 'प्रोफ़ाइल सहेजें',
            'profile.saved': 'प्रोफ़ाइल इस डिवाइस पर सहेजी गई।',

            'hw.updatedAt': 'अपडेट {time}',
            'hw.bridgeOff': 'टेलीमेट्री ब्रिज ऑफ़लाइन है।',
            'hw.bridgeOn': 'टेलीमेट्री ब्रिज सक्रिय है।',
            'hw.bridgeWeakWifi': 'विमान Wi-Fi सिग्नल कमज़ोर है ({rssi} dBm)।',
            'hw.fcActive': 'फ्लाइट कंट्रोलर {mode} मोड में सक्रिय है ({arm})।',
            'hw.fcWaiting': 'फ्लाइट कंट्रोलर सिग्नल की प्रतीक्षा है।',
            'hw.fcTimeout': 'फ्लाइट कंट्रोलर हार्टबीट समय समाप्त।',
            'hw.gpsGood': '{fix} · {sats} उपग्रह · HDOP {hdop}',
            'hw.gpsWait': 'GPS निर्देशांकों की प्रतीक्षा है।',
            'hw.gpsWarnWeak': 'GPS सिग्नल कमज़ोर या अनुपलब्ध है।',
            'hw.battOk': '{volt} · {pct} · {curr}',
            'hw.battNoData': 'बैटरी डेटा अभी प्राप्त नहीं हुआ है।',
            'hw.rcConnected': 'रेडियो नियंत्रण लिंक सक्रिय है ({rssi} dBm)।',
            'hw.rcUnavailable': 'रेडियो सिग्नल शक्ति उपलब्ध नहीं है।',
            'hw.escActive': 'मोटर गति टेलीमेट्री सक्रिय ({rpm} RPM औसत)।',
            'hw.escUnavailable': 'ESC RPM डेटा कनेक्ट नहीं है।',
            'hw.camDisconnected': 'कैमरा मॉड्यूल इस लिंक से जुड़ा नहीं है।',
            'hw.servoNotReported': 'पेलोड रिलीज स्थिति उपलब्ध नहीं है।',
            'hw.servoPwmOnly': 'सर्वो सिग्नल मौजूद है; भौतिक लॉक सेंसर जुड़ा नहीं है।',
            'hw.servoConfirmed': 'पेलोड रिलीज स्थिति: {status}।',
            'hw.warnLinkDown': 'ग्राउंड स्टेशन लिंक डिसकनेक्ट है',
            'hw.warnBridgeOffline': 'विमान टेलीमेट्री लिंक ऑफ़लाइन है',
            'hw.warnFcTimeout': 'फ्लाइट कंट्रोलर हार्टबीट समय समाप्त',
            'hw.warnGpsNoFix': '2D/3D GNSS फ़िक्स की प्रतीक्षा है',
            'hw.warnGpsTimeout': 'GPS सिग्नल अपडेट रुक गए हैं',
            'hw.warnLowBatt': 'कम बैटरी चेतावनी (<20%)',
            'hw.warnWeakRc': 'रेडियो सिग्नल कमज़ोर है',

            'common.status': 'स्थिति',
            'common.destination': 'गंतव्य',
            'common.payload': 'पेलोड',
            'common.mode': 'मोड',
            'common.coordinates': 'निर्देशांक',
            'common.distance': 'दूरी',
            'common.cancel': 'रद्द करें',
            'common.close': 'बंद करें'
        }
    };

    let mediaQueryList = null;
    let mediaListener = null;
    let activeLanguage = 'en';

    function safeReadPrefs() {
        try {
            const storage = global.localStorage || (typeof localStorage !== 'undefined' ? localStorage : null);
            if (!storage) return { ...DEFAULT_PROFILE_PREFS };
            const raw = storage.getItem(PROFILE_PREFS_KEY);
            if (!raw) return { ...DEFAULT_PROFILE_PREFS };
            const parsed = JSON.parse(raw);
            return sanitizeProfilePrefs(parsed);
        } catch (_) {
            return { ...DEFAULT_PROFILE_PREFS };
        }
    }

    function deriveInitials(name, explicit) {
        const cleanExp = String(explicit || '').trim().toUpperCase().replace(/[^A-Z0-9\u0900-\u097F]/g, '');
        if (cleanExp) return cleanExp.slice(0, 3);
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (!parts.length) return 'OP';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return (parts[0][0] + parts[1][0]).toUpperCase();
    }

    function sanitizeProfilePrefs(raw) {
        const input = raw && typeof raw === 'object' ? raw : {};
        const displayName = String(input.displayName || '').trim().slice(0, 40) || DEFAULT_PROFILE_PREFS.displayName;
        const roleTitle = String(input.roleTitle || '').trim().slice(0, 40) || DEFAULT_PROFILE_PREFS.roleTitle;
        const initials = deriveInitials(displayName, input.initials);
        const theme = input.theme === 'dark' || input.theme === 'system' ? input.theme : 'light';
        const language = input.language === 'hi' ? 'hi' : 'en';
        const density = input.density === 'compact' ? 'compact' : 'comfortable';
        return { displayName, roleTitle, initials, theme, language, density };
    }

    function saveProfilePrefs(partial) {
        const prev = getProfilePrefs();
        const nextRaw = { ...prev, ...(partial || {}) };
        if (
            partial &&
            Object.prototype.hasOwnProperty.call(partial, 'displayName') &&
            !Object.prototype.hasOwnProperty.call(partial, 'initials') &&
            prev.initials === deriveInitials(prev.displayName, '')
        ) {
            nextRaw.initials = deriveInitials(nextRaw.displayName, '');
        }
        const merged = sanitizeProfilePrefs(nextRaw);
        try {
            const storage = global.localStorage || (typeof localStorage !== 'undefined' ? localStorage : null);
            if (storage) {
                storage.setItem(PROFILE_PREFS_KEY, JSON.stringify(merged));
            }
        } catch (_) {}
        applyProfilePreferences(merged);
        return merged;
    }

    function getProfilePrefs() {
        return safeReadPrefs();
    }

    function getLanguage() {
        return activeLanguage || getProfilePrefs().language || 'en';
    }

    function t(key, vars = {}, langOverride = null) {
        const lang = langOverride || getLanguage();
        const table = DICT[lang] || DICT.en;
        let str = Object.prototype.hasOwnProperty.call(table, key)
            ? table[key]
            : Object.prototype.hasOwnProperty.call(DICT.en, key)
                ? DICT.en[key]
                : key;
        if (vars && typeof vars === 'object') {
            for (const [k, v] of Object.entries(vars)) {
                str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v ?? ''));
            }
        }
        return str;
    }

    const STATUS_TO_KEY = {
        'Connected': 'status.connected',
        'Live Hardware': 'status.liveHardware',
        'Offline': 'status.offline',
        'Waiting for Telemetry': 'status.waitingTelemetry',
        'Waiting for Data': 'status.waitingData',
        'Stale': 'status.stale',
        'Disconnected': 'status.disconnected',
        'No Fix': 'status.noFix',
        'Unverified': 'status.unverified',
        'Invalid': 'status.invalid',
        'Unavailable': 'status.unavailable',
        'Not Reported': 'status.notReported',
        'Camera Not Connected': 'status.cameraDisconnected',
        'Auth Required': 'status.authRequired',
        'Grounded / Disarmed': 'status.groundedDisarmed',
        'Armed': 'status.armed',
        'Disarmed': 'status.disarmed',
        'Waiting': 'status.waiting',
        'Good': 'gps.qualGood',
        'Moderate': 'gps.qualModerate',
        'Poor': 'gps.qualPoor'
    };

    function translateStatus(rawStatus, langOverride = null) {
        const key = STATUS_TO_KEY[String(rawStatus || '').trim()];
        return key ? t(key, {}, langOverride) : String(rawStatus || '');
    }

    function applyResolvedTheme(themePref) {
        const doc = global.document || (typeof document !== 'undefined' ? document : null);
        if (!doc || !doc.documentElement) return 'light';
        const sysDark = typeof global.matchMedia === 'function'
            ? global.matchMedia('(prefers-color-scheme: dark)').matches
            : false;
        const resolved = themePref === 'system' ? (sysDark ? 'dark' : 'light') : (themePref === 'dark' ? 'dark' : 'light');
        const root = doc.documentElement;
        root.setAttribute('data-theme', resolved);
        if (root.classList) {
            if (typeof root.classList.toggle === 'function') root.classList.toggle('dark', resolved === 'dark');
            else if (resolved === 'dark') root.classList.add('dark');
            else root.classList.remove('dark');
        }
        return resolved;
    }

    function bindSystemThemeWatcher(themePref) {
        if (typeof global.matchMedia !== 'function') return;
        if (mediaQueryList && mediaListener) {
            if (typeof mediaQueryList.removeEventListener === 'function') {
                mediaQueryList.removeEventListener('change', mediaListener);
            } else if (typeof mediaQueryList.removeListener === 'function') {
                mediaQueryList.removeListener(mediaListener);
            }
            mediaQueryList = null;
            mediaListener = null;
        }
        if (themePref !== 'system') return;
        mediaQueryList = global.matchMedia('(prefers-color-scheme: dark)');
        mediaListener = () => {
            applyResolvedTheme('system');
            try {
                if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                    global.dispatchEvent(new global.CustomEvent('medicopter:theme-changed'));
                }
            } catch (_) {}
        };
        if (typeof mediaQueryList.addEventListener === 'function') {
            mediaQueryList.addEventListener('change', mediaListener);
        } else if (typeof mediaQueryList.addListener === 'function') {
            mediaQueryList.addListener(mediaListener);
        }
    }

    function applyDomTranslations(langOverride = null) {
        const lang = langOverride || getLanguage();
        activeLanguage = lang;
        const doc = global.document || (typeof document !== 'undefined' ? document : null);
        if (!doc) return;
        if (doc.documentElement) doc.documentElement.setAttribute('lang', lang);

        if (typeof doc.querySelectorAll === 'function') {
            doc.querySelectorAll('[data-i18n]').forEach((el) => {
                const k = el.getAttribute('data-i18n');
                if (k) el.textContent = t(k, {}, lang);
            });
            doc.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
                const k = el.getAttribute('data-i18n-placeholder');
                if (k) el.setAttribute('placeholder', t(k, {}, lang));
            });
            doc.querySelectorAll('[data-i18n-title]').forEach((el) => {
                const k = el.getAttribute('data-i18n-title');
                if (k) el.setAttribute('title', t(k, {}, lang));
            });
        }
    }

    function applyProfilePreferences(prefsInput = null) {
        const prefs = sanitizeProfilePrefs(prefsInput || getProfilePrefs());
        activeLanguage = prefs.language;

        const doc = global.document || (typeof document !== 'undefined' ? document : null);
        if (doc && doc.documentElement) {
            doc.documentElement.setAttribute('data-density', prefs.density);
            doc.documentElement.setAttribute('lang', prefs.language);
        }
        applyResolvedTheme(prefs.theme);
        bindSystemThemeWatcher(prefs.theme);

        if (doc && typeof doc.getElementById === 'function') {
            const avatarEl = doc.getElementById('profile-avatar-initials');
            const nameEl = doc.getElementById('profile-display-name');
            const roleEl = doc.getElementById('profile-display-role');
            if (avatarEl) avatarEl.textContent = prefs.initials;
            if (nameEl) nameEl.textContent = prefs.displayName;
            if (roleEl) roleEl.textContent = prefs.roleTitle;
        }

        applyDomTranslations(prefs.language);
        return prefs;
    }

    global.MedicopterI18n = {
        PROFILE_PREFS_KEY,
        DEFAULT_PROFILE_PREFS,
        getProfilePrefs,
        saveProfilePrefs,
        sanitizeProfilePrefs,
        deriveInitials,
        applyProfilePreferences,
        applyDomTranslations,
        getLanguage,
        t,
        translateStatus
    };
})(window);
