"""Station master list for the Toshkent-Janubiy - To'qimachi - Xo'jakent line.

Order, names and stop pattern follow the tashtrans.uz timetable (11.2026): 24 stops. Botanika (о.п. Ботаника,
in the 11.2023 timetable) is no longer served and was removed.
`osm_node` is the OpenStreetMap node used for the map position. The distance (km) of every station comes from the
RL dataset (speed_plan_50m / result_50m), see build_route.py.

kind:  station = stansiya (switches, sidings, staff)   halt = o.p. (to'xtash punkti, platform only)
dwell_s: planned dwell used for the synthetic schedule (o.p. 30-60 s, stansiya 60 s,
         Toshkent-Shimoliy 3-5 min per the brief -> 180 s, Chirchiq 2-3 min -> 120 s).
express: stops of the Toshkent - Chinorkent express (tashtrans.uz express timetable 11.2026).
"""

STATIONS = [
    # id,  osm_node,     uz name,                    ru name (timetable),          kind,     dwell_s, express
    ("TJN", 8321581319, "Toshkent-Janubiy", "ст. Южный вокзал", "station", 0, True),
    ("TQM", 2197464147, "To'qimachi", "ст. Тукимачи", "station", 60, False),
    ("TSH", 2204812766, "Toshkent-Shimoliy (Yo'lovchi)", "ст. Северный вокзал", "station", 180, True),
    ("SLR", 2205021829, "Salor", "ст. Салар", "station", 60, True),
    ("SHB", 1212917283, "Shahriobod", "о.п. Шахриабад", "halt", 30, False),
    ("FRZ", 1214661494, "Feruza", "о.п. Феруза", "halt", 30, False),
    ("NRH", 2205078665, "Nurhayot (Yalang'och)", "ст. Нурхаёт (Ялангач)", "station", 60, False),
    ("QDR", 1134060172, "Qodiriya", "ст. Кадырья", "station", 60, False),
    ("QBR", 1212919476, "Qibray", "о.п. Кибрай", "halt", 45, True),
    ("BYQ", 2205273978, "Baytqo'rg'on (Oqqovoq)", "ст. Байткурган (Аккавак)", "station", 60, False),
    ("PLQ", 2985537238, "Po'latquyuvchi", "о.п. Пулаткуювчи", "halt", 30, False),
    ("BZS", 2205274013, "Bo'zsuv", "ст. Бозсу", "station", 60, False),
    ("NYZ", 1512602565, "Niyozbek", "о.п. Ниязбек", "halt", 30, False),
    ("CHR", 1227748147, "Chirchiq", "ст. Чирчик", "station", 120, True),
    ("ARH", 14257379930, "Oronchi (o.p.)", "о.п. Аранчи", "halt", 30, False),
    ("ARS", 2281742610, "Aranchi (st.)", "ст. Аранчи", "station", 60, False),
    ("PRG", 1212921360, "Parg'os", "о.п. Паргос", "halt", 30, False),
    ("ISK", 2985537231, "Iskandar", "о.п. Искандер", "halt", 30, False),
    ("BRJ", 2985537230, "Barraj", "ст. Барраж", "station", 60, False),
    ("GZK", 1227744897, "G'azalkent", "о.п. Газалкент", "halt", 60, True),
    ("BST", 2316446983, "Bo'stonliq", "о.п. Бостанлык", "halt", 30, False),
    ("K53", 2985545820, "53-km", "о.п. 53 км.", "halt", 30, False),
    ("QRQ", 14257685102, "Qoronqul", "о.п. Каранкуль", "halt", 30, False),
    ("XJK", 1124471506, "Xo'jakent", "ст. Ходжикент", "station", 0, True),
]

# Simulation scope requested by the user: Toshkent-Janubiy -> Xo'jakent (km 0 = Toshkent-Janubiy).
SCOPE_FIRST, SCOPE_LAST = "TJN", "XJK"

# Big junction stations: trains enter platform tracks over diverging switches (brief: 25-40 km/h).
JUNCTIONS = {"TJN", "TQM", "TSH", "SLR", "CHR", "XJK"}
