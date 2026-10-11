"""Domain exceptions for the messages module."""


class MessageError(Exception):
    """Base exception for message domain errors."""


class MessageValidationError(MessageError):
    """Raised when a message command violates domain constraints."""


class MessageAccessDeniedError(MessageError):
    """Raised when current channel access does not permit a message mutation."""


class MessageNotFoundError(MessageError):
    """Hide whether a mutation target is missing or owned by another user."""


class MessageEditUnavailableError(MessageError):
    """Signal that repeated concurrent writes prevented an edit from committing."""


class MessageDeleteUnavailableError(MessageError):
    """Signal that concurrent writes prevented a delete transaction from committing."""


class ChannelStreamFencedError(MessageError):
    """Raised when attempting to write to a deleted or fenced channel stream."""


class SequenceAllocationError(MessageError):
    """Raised when sequence allocation fails due to concurrent modifications."""


class ChannelDeletionContractError(MessageError):
    """Raised when incoming channel deletion metadata violates the business contract."""


class ServerStreamFencedError(ChannelStreamFencedError):
    """Raised when a terminal server deletion rejects owned message access."""


class ServerDeletionContractError(MessageError):
    """Raised when incoming server deletion metadata contradicts its durable fence."""
