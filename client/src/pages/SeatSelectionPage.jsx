import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import { eventService } from '../services/eventService.js';
import { bookingService } from '../services/bookingService.js';
import { searchService } from '../services/searchService.js';
import {
  toggleSeatSelection,
  setSeatsLocked,
  setActiveEvent,
  clearSeatSelection,
} from '../store/bookingSlice.js';
import { SeatMap } from '../components/SeatMap.jsx';
import toast from 'react-hot-toast';

export const SeatSelectionPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();

  const { isAuthenticated } = useSelector((state) => state.auth);
  const { eventId: storeEventId, selectedSeats, lockedSeats, lockExpiresAt, activeEvent } = useSelector(
    (state) => state.booking
  );

  const [event, setEvent] = useState(activeEvent);
  const [seatLayout, setSeatLayout] = useState([]);
  const [loading, setLoading] = useState(true);
  const [locking, setLocking] = useState(false);

  // Authentication check
  useEffect(() => {
    if (!isAuthenticated) {
      toast.error('Please log in to select seats and book tickets.');
      navigate('/login', { state: { from: `/events/${id}/select-seats` }, replace: true });
    }
  }, [isAuthenticated, id, navigate]);

  // Clean-up previous event seats if stored eventId mismatches current event
  useEffect(() => {
    if (storeEventId && storeEventId !== id) {
      dispatch(clearSeatSelection());
    }
  }, [id, storeEventId, dispatch]);

  // Release lingering locked seats when returning to seat selection page
  useEffect(() => {
    if (lockedSeats && lockedSeats.length > 0) {
      const seatIdsToUnlock = lockedSeats.map((s) => s.seatId);
      bookingService
        .unlockSeats({ eventId: id, seatIds: seatIdsToUnlock })
        .catch(() => {})
        .finally(() => {
          dispatch(clearSeatSelection());
          searchService.getSeatAvailability(id).then((res) => {
            if (res.data?.seatLayout) setSeatLayout(res.data.seatLayout);
          });
        });
    }
  }, [id, lockedSeats, dispatch]);

  // Initial load
  useEffect(() => {
    const fetchEventAndSeats = async () => {
      try {
        setLoading(true);
        const [eventRes, seatRes] = await Promise.all([
          eventService.getEventById(id),
          searchService.getSeatAvailability(id).catch(() => ({ data: { seatLayout: [] } })),
        ]);

        const eventData = eventRes.data;
        setEvent(eventData);
        dispatch(setActiveEvent(eventData));
        setSeatLayout(seatRes.data?.seatLayout || eventData?.seatLayout || []);
      } catch (_err) {
        toast.error('Failed to load seat layout.');
      } finally {
        setLoading(false);
      }
    };

    fetchEventAndSeats();
  }, [id, dispatch]);

  // Periodic polling for real-time seat lock sync (every 2.5 seconds)
  useEffect(() => {
    const pollInterval = setInterval(async () => {
      try {
        const seatRes = await searchService.getSeatAvailability(id);
        if (seatRes.data?.seatLayout && Array.isArray(seatRes.data.seatLayout)) {
          setSeatLayout(seatRes.data.seatLayout);
        }
      } catch (_err) {
        // Silently ignore background poll failure
      }
    }, 2500);

    return () => clearInterval(pollInterval);
  }, [id]);

  // Check lock expiration
  useEffect(() => {
    if (lockExpiresAt && Date.now() > lockExpiresAt) {
      dispatch(clearSeatSelection());
    }
  }, [lockExpiresAt, dispatch]);

  // Filter selectedSeats to strictly match seats present in the current event layout
  const validSeatIds = new Set();
  (seatLayout || []).forEach((rowObj) => {
    (rowObj.seats || []).forEach((s) => {
      const sId = s.seatId || `${rowObj.row || rowObj.rowLabel}-${s.seatNumber}`;
      validSeatIds.add(sId);
    });
  });

  const sanitizedSelectedSeats = validSeatIds.size > 0
    ? selectedSeats.filter((s) => validSeatIds.has(s.seatId))
    : [];

  const handleToggleSeat = async (seat) => {
    const sId = seat.seatId;
    const isCurrentlySelected = selectedSeats.some((s) => s.seatId === sId);

    // Toggle in local store
    dispatch(toggleSeatSelection(seat));

    if (isCurrentlySelected) {
      // User is unchecking / deselecting this seat — release any lock immediately in Redis and MongoDB!
      try {
        await bookingService.unlockSeats({
          eventId: id,
          seatIds: [sId],
        });
        const res = await searchService.getSeatAvailability(id);
        if (res.data?.seatLayout) setSeatLayout(res.data.seatLayout);
      } catch (_err) {
        // Silently handle
      }
    }
  };

  const handleConfirmLock = async () => {
    if (!isAuthenticated) {
      toast.error('Please log in to reserve seats.');
      navigate('/login');
      return;
    }

    if (sanitizedSelectedSeats.length === 0) {
      toast.error('Please select at least one seat.');
      return;
    }

    try {
      setLocking(true);
      const seatIds = sanitizedSelectedSeats.map((s) => s.seatId);

      await bookingService.lockSeats({
        eventId: id,
        seatIds,
      });

      const expiresAt = Date.now() + 10 * 60 * 1000;
      dispatch(
        setSeatsLocked({
          seats: sanitizedSelectedSeats,
          expiresAt,
        })
      );

      navigate('/checkout');
    } catch (err) {
      const msg = err?.response?.data?.message || 'Some of your selected seats are no longer available.';
      toast.error(msg);
      searchService.getSeatAvailability(id).then((res) => {
        if (res.data?.seatLayout) setSeatLayout(res.data.seatLayout);
      });
    } finally {
      setLocking(false);
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center min-h-[60vh]">
        <div className="w-10 h-10 border-4 border-indigo-500/30 border-t-indigo-500 rounded-full animate-spin"></div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      {/* Header Info */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <span className="text-xs font-bold text-indigo-600 uppercase tracking-wider">
            Step 1 of 2 — Seat Selection
          </span>
          <h1 className="text-2xl font-bold text-slate-900 mt-1">{event?.title}</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {event?.venue}, {event?.city}
          </p>
        </div>
      </div>

      {/* Visual Seat Map */}
      <SeatMap
        event={event}
        seatLayout={seatLayout}
        selectedSeats={sanitizedSelectedSeats}
        lockedSeats={lockedSeats}
        lockExpiresAt={lockExpiresAt}
        onToggleSeat={handleToggleSeat}
        onConfirmLock={handleConfirmLock}
        loading={locking}
      />
    </div>
  );
};
